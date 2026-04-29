const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs-extra');
const { exec, spawn } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);
const uuid = require('uuid');

// Logging function with timestamp
function log(message) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`);
}

// Error logging function with timestamp
function logError(message) {
  const timestamp = new Date().toISOString();
  console.error(`[${timestamp}] ${message}`);
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/projects', express.static(path.join(__dirname, 'projects')));

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const PROJECT_DIR = path.join(__dirname, 'projects');
const TEMPLATE_DIR = path.join(__dirname, 'template');
fs.ensureDirSync(UPLOAD_DIR);
fs.ensureDirSync(PROJECT_DIR);

// Multer storage
const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${uuid.v4()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 500 * 1024 * 1024 } });

// ── PROGRESS UTILS ────────────────────────────────────────────────────
async function setProgress(projectId, stage, message, percent = null) {
  const progressPath = path.join(PROJECT_DIR, projectId, 'progress.json');
  const data = { stage, message, percent, updatedAt: Date.now() };
  await fs.writeJson(progressPath, data, { spaces: 2 });
  log(`[${projectId}] Progress updated: ${stage} - ${message} (${percent}%)`);
}

async function getProgress(projectId) {
  const progressPath = path.join(PROJECT_DIR, projectId, 'progress.json');
  if (await fs.pathExists(progressPath)) return fs.readJson(progressPath);
  return null;
}

// ── UTILITIES ─────────────────────────────────────────────────────────

function runCmd(cmd, opts = {}) {
  const { timeout = 120000 } = opts; // 2 minute default timeout
  // Don't pass our manual timeout to exec's own timeout option to avoid race conditions
  const execOpts = { ...opts };
  delete execOpts.timeout;
  return new Promise((resolve, reject) => {
    const child = exec(cmd, { maxBuffer: 50 * 1024 * 1024, ...execOpts }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Command failed: ${error.message}\nStderr: ${stderr}`));
      } else {
        resolve({ stdout, stderr });
      }
    });

    // Manual timeout
    if (timeout) {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Command timed out after ${timeout}ms: ${cmd.substring(0, 100)}...`));
      }, timeout);
      child.on('exit', () => clearTimeout(timer));
    }
  });
}

async function getVideoInfo(videoPath) {
  log(`开始获取视频信息: ${videoPath}`);
  const cmd = `ffprobe -v quiet -print_format json -show_format -show_streams "${videoPath}"`;
  log(`执行命令: ${cmd}`);
  try {
    const { stdout } = await runCmd(cmd, { timeout: 60000 }); // 60 second timeout for ffprobe
    log(`视频信息获取完成`);
    return JSON.parse(stdout);
  } catch (err) {
    logError(`获取视频信息失败: ${err.message}`);
    throw err;
  }
}

// Extract key frames: always use timed extraction (reliable coverage) + scene detection for highlights
async function extractKeyFrames(videoPath, outDir) {
  await fs.ensureDir(outDir);

  // Step 1: Always extract frames at 0.5 fps (one every 2s) for reliable coverage
  const timedDir = path.join(outDir, 'timed');
  await fs.ensureDir(timedDir);
  const timedCmd = `ffmpeg -y -i "${videoPath}" -vf "fps=0.5,scale=1080:-1" -q:v 2 "${path.join(timedDir, 'timed_%04d.jpg')}"`;
  try {
    await runCmd(timedCmd);
  } catch (e) {
    logError('Timed frame extraction failed: ' + e.message);
  }

  // Step 2: Scene detection for important visual transitions (lower threshold for more frames)
  const sceneDir = path.join(outDir, 'scene');
  await fs.ensureDir(sceneDir);
  const sceneLogPath = path.join(outDir, 'scene_detect.log');
  const sceneCmd = `ffmpeg -y -i "${videoPath}" -vf "select=gt(scene\\,0.2),showinfo,scale=1080:-1" -vsync vfr -q:v 2 "${path.join(sceneDir, 'scene_%04d.jpg')}" 2> "${sceneLogPath}"`;
  try {
    await runCmd(sceneCmd);
  } catch (e) {
    logError('Scene detection failed: ' + e.message);
  }

  // Parse scene detection timestamps
  let logContent = '';
  try { logContent = await fs.readFile(sceneLogPath, 'utf-8'); } catch (e) { /* ignore */ }

  const sceneTimestamps = [];
  const regex = /pts_time:([\d.]+)/g;
  let match;
  while ((match = regex.exec(logContent)) !== null) {
    sceneTimestamps.push(parseFloat(match[1]));
  }

  const sceneFiles = (await fs.readdir(sceneDir))
    .filter(f => f.endsWith('.jpg'))
    .sort();

  // Build scene frame list with timestamps
  const sceneFrames = sceneFiles.map((f, i) => ({
    time: sceneTimestamps[i] || 0,
    sourcePath: path.join(sceneDir, f),
  }));

  // Build timed frame list (every 2 seconds)
  const timedFiles = (await fs.readdir(timedDir))
    .filter(f => f.endsWith('.jpg'))
    .sort();
  const timedFrames = timedFiles.map((f, i) => ({
    time: i * 2,
    sourcePath: path.join(timedDir, f),
  }));

  // Merge: start with timed frames, add scene frames that are far enough (>1.5s) from any timed frame
  const merged = [...timedFrames];
  for (const sf of sceneFrames) {
    const tooClose = merged.some(mf => Math.abs(mf.time - sf.time) < 1.5);
    if (!tooClose) {
      merged.push(sf);
    }
  }

  // Sort by time and copy to final location with sequential names
  merged.sort((a, b) => a.time - b.time);

  for (let i = 0; i < merged.length; i++) {
    const destName = `frame_${String(i + 1).padStart(4, '0')}.jpg`;
    await fs.copy(merged[i].sourcePath, path.join(outDir, destName));
  }

  // Clean up temp dirs
  await fs.remove(timedDir).catch(() => {});
  await fs.remove(sceneDir).catch(() => {});

  log(`Extracted ${merged.length} keyframes (${timedFrames.length} timed + ${sceneFrames.length} scene → ${merged.length} merged)`);

  return merged.map((f, i) => ({
    file: `frame_${String(i + 1).padStart(4, '0')}.jpg`,
    time: f.time,
  }));
}

async function extractAudio(videoPath, outPath) {
  const cmd = `ffmpeg -y -i "${videoPath}" -vn -acodec pcm_s16le -ar 16000 -ac 1 "${outPath}"`;
  await runCmd(cmd);
}

async function transcribeAudio(audioPath, outDir) {
  await fs.ensureDir(outDir);
  // Use whisper small model for better Chinese accuracy
  const cmd = `whisper "${audioPath}" --model small --language zh --output_format json --output_dir "${outDir}"`;
  try {
    await runCmd(cmd);
  } catch (err) {
    logError('Whisper transcription failed: ' + err.message);
    // Return null if transcription fails, don't block the whole process
    return null;
  }
  const jsonPath = path.join(outDir, path.basename(audioPath, path.extname(audioPath)) + '.json');
  if (await fs.pathExists(jsonPath)) {
    return fs.readJson(jsonPath);
  }
  return null;
}

function smartGroupSegments(segments, maxDuration = 7, minPauseSec = 0.5) {
  const groups = [];
  let currentGroup = [];

  // Semantic paragraph starters (common Chinese transition phrases)
  const paragraphStarters = [
    '今天讲', '你只要', '更强大', '接下来', '最后', '建议', '注意',
    '首先', '然后', '但是', '而且', '最重要的是', '关键是'
  ];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];

    if (currentGroup.length === 0) {
      currentGroup.push(seg);
      continue;
    }

    const groupStart = currentGroup[0].start;
    const groupEnd = seg.end;
    const groupDuration = groupEnd - groupStart;
    const last = currentGroup[currentGroup.length - 1];
    const gap = seg.start - last.end;
    const text = (seg.text || '').trim();

    const isNewParagraph = paragraphStarters.some(p => text.startsWith(p));

    // Split if: long pause, semantic break, or duration exceeds max
    if (isNewParagraph || gap > minPauseSec || groupDuration > maxDuration) {
      groups.push([...currentGroup]);
      currentGroup = [seg];
    } else {
      currentGroup.push(seg);
    }
  }

  if (currentGroup.length > 0) groups.push(currentGroup);

  // Post-merge: avoid tiny groups by merging very short (< 1.5s) ones into previous,
  // but only if the merged group doesn't exceed maxDuration + 1s
  const merged = [];
  for (const g of groups) {
    const dur = g[g.length - 1].end - g[0].start;
    const prevDur = merged.length > 0 ? merged[merged.length - 1][merged[merged.length - 1].length - 1].end - merged[merged.length - 1][0].start : 0;
    if (merged.length > 0 && dur < 1.5 && prevDur + dur <= maxDuration + 1) {
      merged[merged.length - 1].push(...g);
    } else {
      merged.push([...g]);
    }
  }
  return merged;
}

function pickEffectByContent(text, segIndex, totalSegs) {
  const t = (text || '').trim();
  // Director structure: first and last get title treatment for bookend effect
  if (segIndex === 0) return 'glitch-title';
  if (segIndex === totalSegs - 1) return 'glitch-title';

  // Emotional / exclamation → explosive title
  const exclamations = (t.match(/[！!]/g) || []).length;
  const questions = (t.match(/[？?]/g) || []).length;
  const strongWords = ['失业', '焊死', '炸裂', '震惊', '逆天', '神级', '无敌', '必看'];
  const hasStrong = strongWords.some(w => t.includes(w));
  if (exclamations >= 1 || hasStrong || t.length <= 15) return 'glitch-title';

  // Action steps / tutorial → code-block terminal feel
  const actionWords = ['只要', '上传', '选择', '输入', '点击', '打开', '登录', '注册', '下载', '安装', '设置'];
  const hasAction = actionWords.some(w => t.includes(w));
  if (hasAction && t.length < 60) return 'code-block';

  // Emphasis / comparison / contrast → highlight pulse
  // Use stricter matching so "最新" doesn't trigger on "更"
  const emphasisWords = ['但是', '而且', '更加', '更是', '最', '完全', '彻底', '绝对', '完全免费', '没有广告'];
  const hasEmphasis = emphasisWords.some(w => t.includes(w));
  if (hasEmphasis || questions >= 1) return 'highlight';

  // Multiple items / list feel → content-card
  const listMarkers = t.split(/[,，、]/).length;
  if (listMarkers >= 3 || t.length > 40) return 'content-card';

  return 'content-card';
}

// Extract content keywords from Chinese text for personalized prompts
function extractContentKeywords(text) {
  if (!text) return '';
  // Split into sentences
  const sentences = text.split(/[。！？.!?]/).map(s => s.trim()).filter(s => s.length >= 3);
  if (sentences.length === 0) return text.slice(0, 30);

  // Pick the most informative sentences (longer sentences tend to carry more meaning)
  // Remove common filler words to find meaningful phrases
  const fillerWords = new Set(['的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '看', '好', '这', '那', '呢', '吗', '吧', '啊', '对', '与', '及', '而', '或', '但', '因为', '所以', '如果', '虽然', '然后', '但是', '而且', '一个', '可以', '自己', '我们', '他们', '这个', '那个', '什么', '怎么', '现在', '已经', '就是', '还是', '没有', '个', '来', '把', '被', '让', '给', '从', '向', '为', '以', '它', '他', '她', '们', '些', '所', '等', '之', '中', '后', '前', '里', '外', '下']);

  // Extract key phrases by removing filler words from sentences and keeping the longest meaningful chunks
  const keyPhrases = [];
  for (const sentence of sentences) {
    // Split sentence into segments by punctuation, keep longest segments
    const segments = sentence.split(/[,，、\s]+/).filter(s => s.length >= 2);
    for (const seg of segments) {
      // Remove filler chars and check if still meaningful
      const meaningful = [...seg].filter(c => !fillerWords.has(c)).join('');
      if (meaningful.length >= 3) {
        keyPhrases.push({ phrase: seg, score: meaningful.length });
      }
    }
  }

  // Sort by score and deduplicate
  keyPhrases.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const top = [];
  for (const c of keyPhrases) {
    const key = c.phrase;
    if (!seen.has(key) && key.length >= 2) {
      seen.add(key);
      top.push(key);
      if (top.length >= 4) break;
    }
  }

  return top.length > 0 ? top.join('、') : sentences[0].slice(0, 20);
}

function autoGeneratePrompt(segmentText, segIndex, totalSegs) {
  const text = segmentText.slice(0, 80);
  const effect = pickEffectByContent(segmentText, segIndex, totalSegs);
  const keywords = extractContentKeywords(segmentText);

  const effectTypes = {
    'glitch-title': {
      effect: 'glitch-title',
      longDesc: `【开场/结尾画面】原视频关键帧全屏清晰展示，底部叠加半透明毛玻璃字幕条显示"${keywords}"，画面简洁大气，适合作为视频开场或结尾。`,
      shortDesc: `开场画面，全屏关键帧 + 底部字幕，内容：${keywords}`,
    },
    'content-card': {
      effect: 'content-card',
      longDesc: `【内容讲解画面】原视频关键帧全屏展示，画面清晰无遮挡，底部半透明字幕条同步显示解说文字："${keywords}"。画面干净简洁，让观众专注于视频内容本身。`,
      shortDesc: `全屏关键帧 + 底部字幕，内容：${keywords}`,
    },
    'highlight': {
      effect: 'highlight',
      longDesc: `【重点画面】原视频关键帧全屏清晰展示，底部字幕条突出显示"${keywords}"。画面焦点集中在关键帧内容上，适合强调重点信息的场景。`,
      shortDesc: `全屏关键帧 + 底部字幕，重点：${keywords}`,
    },
    'image-show': {
      effect: 'image-show',
      longDesc: `【画面展示】原视频关键帧全屏显示，清晰饱满无遮挡，底部半透明字幕条显示"${keywords}"。简洁直接，适合需要观众看清画面的场景。`,
      shortDesc: `全屏画面 + 底部字幕：${keywords}`,
    },
    'code-block': {
      effect: 'code-block',
      longDesc: `【步骤演示画面】原视频关键帧全屏展示，底部字幕条显示操作步骤："${keywords}"。画面清晰直观，适合教程和操作演示类内容。`,
      shortDesc: `全屏关键帧 + 底部步骤字幕：${keywords}`,
    },
  };

  const tpl = effectTypes[effect] || effectTypes['content-card'];

  return {
    effect: tpl.effect,
    description: tpl.shortDesc,
    longDescription: tpl.longDesc,
    style: 'dark-green-tech',
    notes: `根据内容"${text}..."自动选择${tpl.effect}效果，主题：${keywords}`
  };
}

// Return ALL keyframes within the given time range (for multi-keyframe support)
function pickKeyFramesInRange(keyframes, startSec, endSec) {
  if (!keyframes || keyframes.length === 0) return [];
  const inRange = keyframes.filter(kf => kf.time >= startSec && kf.time <= endSec);
  // If none in range, return the single closest one as fallback
  if (inRange.length === 0) {
    const midSec = (startSec + endSec) / 2;
    const closest = keyframes.reduce((a, b) =>
      Math.abs(a.time - midSec) < Math.abs(b.time - midSec) ? a : b
    );
    return [closest];
  }
  return inRange.sort((a, b) => a.time - b.time);
}

function pickKeyFrame(keyframes, startSec, endSec, usedFiles = new Set()) {
  if (!keyframes || keyframes.length === 0) return null;

  // Find keyframes within the time range
  const inRange = keyframes.filter(kf => kf.time >= startSec && kf.time <= endSec);
  const midSec = (startSec + endSec) / 2;

  // Priority 1: unused keyframe within time range
  const unusedInRange = inRange.filter(kf => !usedFiles.has(kf.file));
  if (unusedInRange.length > 0) {
    const best = unusedInRange.reduce((a, b) =>
      Math.abs(a.time - midSec) < Math.abs(b.time - midSec) ? a : b
    );
    usedFiles.add(best.file);
    return best.file;
  }

  // Priority 2: any keyframe within time range (even if already used — it IS the right frame)
  if (inRange.length > 0) {
    const best = inRange.reduce((a, b) =>
      Math.abs(a.time - midSec) < Math.abs(b.time - midSec) ? a : b
    );
    usedFiles.add(best.file);
    return best.file;
  }

  // Priority 3: closest unused keyframe outside range
  const unusedAll = keyframes.filter(kf => !usedFiles.has(kf.file));
  const pool = unusedAll.length > 0 ? unusedAll : keyframes;
  const best = pool.reduce((a, b) =>
    Math.abs(a.time - midSec) < Math.abs(b.time - midSec) ? a : b
  );
  usedFiles.add(best.file);
  return best.file;
}

// ── BACKGROUND ANALYSIS ───────────────────────────────────────────────
async function analyzeVideo(projectId, videoPath, projectVideoPath) {
  try {
    log(`[${projectId}] 开始分析视频...`);
    await setProgress(projectId, 'analyzing', '正在分析视频信息...', 5);
    const info = await getVideoInfo(videoPath);
    const videoStream = info.streams.find(s => s.codec_type === 'video');
    const duration = parseFloat(info.format.duration) || 0;
    const width = videoStream ? videoStream.width : 1920;
    const height = videoStream ? videoStream.height : 1080;
    log(`[${projectId}] 视频信息: ${width}x${height}, 时长: ${duration}s`);

    await fs.copy(videoPath, projectVideoPath);
    await setProgress(projectId, 'analyzing', '正在提取关键帧画面...', 25);
    log(`[${projectId}] 开始提取关键帧...`);

    const framesDir = path.join(PROJECT_DIR, projectId, 'frames');
    const keyframes = await extractKeyFrames(projectVideoPath, framesDir);
    log(`[${projectId}] 提取了 ${keyframes.length} 个关键帧`);

    await setProgress(projectId, 'analyzing', '正在提取音频...', 50);
    log(`[${projectId}] 开始提取音频...`);
    const audioPath = path.join(PROJECT_DIR, projectId, 'audio.wav');
    await extractAudio(projectVideoPath, audioPath);
    log(`[${projectId}] 音频提取完成`);

    // Also extract original audio track for BGM
    const bgmPath = path.join(PROJECT_DIR, projectId, 'bgm.aac');
    try {
      await runCmd(`ffmpeg -y -i "${projectVideoPath}" -vn -c:a copy "${bgmPath}"`);
      log(`[${projectId}] BGM 提取完成`);
    } catch (e) {
      log(`[${projectId}] BGM 提取跳过（可能无音频轨道）`);
    }

    await setProgress(projectId, 'analyzing', '正在进行语音识别（small模型，可能需要一些时间）...', 65);
    log(`[${projectId}] 开始语音识别...`);
    const whisperDir = path.join(PROJECT_DIR, projectId, 'whisper');
    const transcript = await transcribeAudio(audioPath, whisperDir);
    log(`[${projectId}] 语音识别完成，识别到 ${transcript ? transcript.segments?.length || 0 : 0} 个片段`);

    await setProgress(projectId, 'analyzing', '正在生成片段和提示词...', 90);
    log(`[${projectId}] 生成片段和提示词...`);

    let segments = [];
    if (transcript && transcript.segments) {
      const groups = smartGroupSegments(transcript.segments, 7, 0.5);
      log(`[${projectId}] 分组为 ${groups.length} 个片段`);
      segments = groups.map((group, i) => {
        const start = group[0].start;
        const end = group[group.length - 1].end;
        const fullText = group.map(g => g.text.trim()).join(' ');
        const inRangeFrames = pickKeyFramesInRange(keyframes, start, end);
        return {
          id: `seg_${i}`,
          start,
          end,
          duration: end - start,
          promptText: autoGeneratePrompt(fullText, i, groups.length).longDescription,
          subtitle: fullText,
          voiceText: fullText,
          keyFrames: inRangeFrames.map(kf => ({
            file: kf.file,
            time: kf.time,
            enabled: true,
          })),
          prompt: autoGeneratePrompt(fullText, i, groups.length),
          voiceFile: null,
        };
      });
    } else {
      const chunkDuration = 5;
      const numChunks = Math.ceil(duration / chunkDuration);
      for (let i = 0; i < numChunks; i++) {
        const start = i * chunkDuration;
        const end = Math.min((i + 1) * chunkDuration, duration);
        const inRangeFrames = pickKeyFramesInRange(keyframes, start, end);
        const label = `片段 ${i + 1}`;
        segments.push({
          id: `seg_${i}`,
          start,
          end,
          duration: end - start,
          promptText: autoGeneratePrompt(label, i, numChunks).longDescription,
          subtitle: label,
          voiceText: label,
          keyFrames: inRangeFrames.map(kf => ({
            file: kf.file,
            time: kf.time,
            enabled: true,
          })),
          prompt: autoGeneratePrompt(label, i, numChunks),
          voiceFile: null,
        });
      }
    }

    // Auto-populate title and lines from subtitle for auto mode
    segments.forEach(seg => {
      const sentences = (seg.subtitle || '').split(/[。！？.!?]/).map(s => s.trim()).filter(Boolean);
      if (!seg.title && sentences.length > 0) {
        seg.title = sentences[0].slice(0, 20);
      }
      if (!seg.lines && sentences.length > 1) {
        seg.lines = sentences.slice(1, 4);
      }
    });

    const projectConfig = {
      id: projectId,
      originalVideo: `/uploads/${path.basename(videoPath)}`,
      projectVideo: `/projects/${projectId}/input.mp4`,
      duration,
      width,
      height,
      orientation: width >= height ? 'landscape' : 'portrait',
      mode: 'auto',
      useOriginalVideoBg: false,
      stepIndicator: { type: 'dynamic' },
      segments,
      title: path.basename(videoPath, path.extname(videoPath)),
      globalStyle: {
        theme: 'dark-green-tech',
        primaryColor: '#76B900',
        backgroundColor: '#040802',
      },
      renderStatus: 'idle',
    };

    await fs.writeJson(path.join(PROJECT_DIR, projectId, 'config.json'), projectConfig, { spaces: 2 });
    await setProgress(projectId, 'done', '分析完成', 100);
  } catch (err) {
    logError('Analysis error: ' + err.message);
    await setProgress(projectId, 'error', err.message, 0);
  }
}

// ── API ROUTES ─────────────────────────────────────────────────────────

// Upload video
app.post('/api/upload', upload.single('video'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No file uploaded' });

    const mode = req.body.mode || 'auto';
    const projectId = uuid.v4();
    const projectPath = path.join(PROJECT_DIR, projectId);
    await fs.ensureDir(projectPath);

    const videoPath = file.path;
    const projectVideoPath = path.join(projectPath, 'input.mp4');

    if (mode === 'template') {
      log(`[${projectId}] 创建模板项目...`);
      await setProgress(projectId, 'uploaded', '正在创建模板项目...', 0);

      const info = await getVideoInfo(videoPath);
      const videoStream = info.streams.find(s => s.codec_type === 'video');
      const duration = parseFloat(info.format.duration) || 0;
      const width = videoStream ? videoStream.width : 1920;
      const height = videoStream ? videoStream.height : 1080;
      await fs.copy(videoPath, projectVideoPath);

      const defaultEffects = ['glitch-title', 'content-card', 'content-card', 'content-card', 'glitch-title'];
      const defaultTitles = ['GPT IMAGE', '接入最新GPT图像模型', '电商详情图一键生成', '完全免费 没有广告', '设计师失业了'];
      const defaultSubtitles = [
        '这是一个无限免费生成图像的AI图像生成器',
        '这个网站接入了最新的GPT图像模型，不管是文生图片、图生图片，甚至是图生视频、生成数字人的，通通一键搞定。',
        '你只要上传一张产品图，选择图像模型并输入一句话，它就能自动生成电商详情图。',
        '更强大的是网站承诺完全免费，没有广告。',
        '这下设计师彻底失业了，建议直接焊死。',
      ];
      const defaultLines = [
        ['无限免费生成图像的AI神器'],
        ['支持文生图片、图生图片', '甚至图生视频、生成数字人', '通通一键搞定'],
        ['上传一张产品图', '选择图像模型并输入一句话', '自动生成电商详情图'],
        ['更强大的是网站承诺', '完全免费，没有广告'],
        ['建议直接焊死'],
      ];
      const defaultDurations = [10.08, 8.00, 7.20, 4.16, 4.00];

      const segments = defaultDurations.map((dur, i) => ({
        id: `seg_${i}`,
        start: 0,
        end: dur,
        duration: dur,
        title: defaultTitles[i],
        lines: defaultLines[i],
        subtitle: defaultSubtitles[i],
        voiceText: defaultSubtitles[i],
        promptText: '',
        keyFrames: [],
        prompt: { effect: defaultEffects[i], description: '', longDescription: '', style: 'dark-green-tech', notes: '' },
        voiceFile: null,
      }));

      const projectConfig = {
        id: projectId,
        originalVideo: `/uploads/${path.basename(videoPath)}`,
        projectVideo: `/projects/${projectId}/input.mp4`,
        duration,
        width,
        height,
        orientation: width >= height ? 'landscape' : 'portrait',
        mode: 'template',
        useOriginalVideoBg: true,
        stepIndicator: { type: 'fixed', count: 4 },
        segments,
        title: path.basename(videoPath, path.extname(videoPath)),
        globalStyle: { theme: 'dark-green-tech', primaryColor: '#76B900', backgroundColor: '#040802' },
        renderStatus: 'idle',
      };

      await fs.writeJson(path.join(projectPath, 'config.json'), projectConfig, { spaces: 2 });
      await setProgress(projectId, 'done', '模板项目创建完成', 100);
      log(`[${projectId}] 模板项目创建完成`);
      res.json({ success: true, projectId, message: '模板项目创建完成' });
    } else {
      // Auto mode: background analysis
      await setProgress(projectId, 'uploaded', '文件上传完成，开始分析...', 0);
      log(`[${projectId}] 文件上传完成，开始后台分析...`);

      analyzeVideo(projectId, videoPath, projectVideoPath).catch(err => {
        logError(`[${projectId}] Analysis error: ${err.message}`);
        logError(err.stack);
      });

      res.json({ success: true, projectId, message: '上传成功，正在后台分析中...' });
    }
  } catch (err) {
    logError('Upload error: ' + err.message);
    res.status(500).json({ error: err.message });
  }
});

// Get progress
app.get('/api/projects/:id/progress', async (req, res) => {
  try {
    const progress = await getProgress(req.params.id);
    if (!progress) return res.status(404).json({ error: 'No progress found' });
    res.json(progress);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get project config
app.get('/api/projects/:id', async (req, res) => {
  try {
    const configPath = path.join(PROJECT_DIR, req.params.id, 'config.json');
    if (!await fs.pathExists(configPath)) return res.status(404).json({ error: 'Project not found' });
    const config = await fs.readJson(configPath);
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update project config
app.post('/api/projects/:id', async (req, res) => {
  try {
    const configPath = path.join(PROJECT_DIR, req.params.id, 'config.json');
    if (!await fs.pathExists(configPath)) return res.status(404).json({ error: 'Project not found' });
    const config = await fs.readJson(configPath);
    const updated = { ...config, ...req.body, id: config.id };
    await fs.writeJson(configPath, updated, { spaces: 2 });
    res.json({ success: true, config: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Generate voice for a segment
app.post('/api/projects/:id/voice/:segId', async (req, res) => {
  try {
    const { id, segId } = req.params;
    log(`[${id}] 开始生成片段 ${segId} 的配音...`);
    const configPath = path.join(PROJECT_DIR, id, 'config.json');
    const config = await fs.readJson(configPath);
    const segment = config.segments.find(s => s.id === segId);
    if (!segment) return res.status(404).json({ error: 'Segment not found' });

    const voicePath = path.join(PROJECT_DIR, id, `voice_${segId}.wav`);
    const text = segment.voiceText || segment.subtitle || '';
    if (!text.trim()) return res.status(400).json({ error: 'Empty voice text' });

    await setProgress(id, 'voice', `正在生成片段 ${segId} 的配音...`, null);
    log(`[${id}] 调用 VoxCPM 生成配音...`);

    const voxCPMPython = process.env.VOXCPM_PYTHON || '/home/ppcorn/miniconda3/envs/voxcpm/bin/python';
    const cmd = `${voxCPMPython} -c "import voxcpm; voxcpm.tts('${text}', '${voicePath}')"`;
    await runCmd(cmd);
    log(`[${id}] 配音生成完成`);

    const { stdout } = await runCmd(`python3 -c "import wave; w=wave.open('${voicePath}','rb'); print(w.getnframes()/w.getframerate())"`);
    const voiceDuration = parseFloat(stdout.trim());

    segment.voiceFile = `/projects/${id}/voice_${segId}.wav`;
    segment.voiceDuration = voiceDuration;
    segment.duration = Math.max(segment.duration || 5, voiceDuration + 0.5);
    await fs.writeJson(configPath, config, { spaces: 2 });
    await setProgress(id, 'idle', '配音完成', null);

    res.json({ success: true, voiceDuration, voiceFile: segment.voiceFile });
  } catch (err) {
    logError('Voice generation error: ' + err.message);
    await setProgress(id, 'error', err.message, null);
    res.status(500).json({ error: err.message });
  }
});

// Internal: generate voices for all segments (used by endpoint and preview/render pipeline)
async function generateAllVoicesInternal(projectId, config) {
  const configPath = path.join(PROJECT_DIR, projectId, 'config.json');
  log(`[${projectId}] 开始生成全部配音...`);
  await setProgress(projectId, 'voice-all', '正在批量生成配音...', 0);

  const voiceLines = config.segments.map((seg, i) => {
    const text = seg.voiceText || seg.subtitle || '';
    return `    ("seg_${i}", "${text.replace(/"/g, '\\"')}"),`;
  }).join('\n');

  const scriptPath = path.join(PROJECT_DIR, projectId, 'gen_voice_all.py');
  const pythonScript = `from voxcpm import VoxCPM
import soundfile as sf
import wave
import os

model = VoxCPM.from_pretrained("/home/ppcorn/voxcpm/pretrained_models/VoxCPM2", load_denoiser=False)
ref_audio = "/home/ppcorn/qwen3tts/hjf_test.wav"

segments = [
${voiceLines}
]

durations = {}
for name, text in segments:
    if not text.strip():
        durations[name] = 0
        continue
    out_path = os.path.join("${path.join(PROJECT_DIR, projectId)}", f"voice_{name}.wav")
    wav = model.generate(
        text="(正常语速，清晰)" + text,
        reference_wav_path=ref_audio,
        cfg_value=2.0,
        inference_timesteps=10,
    )
    sf.write(out_path, wav, model.tts_model.sample_rate)
    with wave.open(out_path, 'rb') as w:
        dur = w.getnframes() / w.getframerate()
        durations[name] = dur
    print(f"{name}: {dur:.2f}s")

print("DURATIONS:", durations)
`;
  await fs.writeFile(scriptPath, pythonScript);

  const envPath = '/home/ppcorn/miniconda3/envs/voxcpm/bin/python';
  await runCmd(`${envPath} "${scriptPath}"`, { timeout: 600000 });

  // Refresh config and update voice info
  const freshConfig = await fs.readJson(configPath);
  for (let i = 0; i < freshConfig.segments.length; i++) {
    const seg = freshConfig.segments[i];
    const voiceFile = path.join(PROJECT_DIR, projectId, `voice_seg_${i}.wav`);
    if (await fs.pathExists(voiceFile)) {
      const { stdout } = await runCmd(`python3 -c "import wave; w=wave.open('${voiceFile}','rb'); print(w.getnframes()/w.getframerate())"`);
      seg.voiceFile = `/projects/${projectId}/voice_seg_${i}.wav`;
      seg.voiceDuration = parseFloat(stdout.trim());
      // Extend segment duration to fit the full voice audio
      seg.duration = Math.max(seg.duration || 5, seg.voiceDuration + 0.5);
    }
  }

  freshConfig.renderStatus = 'voice_done';
  await fs.writeJson(configPath, freshConfig, { spaces: 2 });
  await setProgress(projectId, 'idle', '全部配音生成完成', 100);
  log(`[${projectId}] 全部配音生成完成`);
  return freshConfig;
}

// Generate voice for all segments (HTTP endpoint)
app.post('/api/projects/:id/voice-all', async (req, res) => {
  try {
    const { id } = req.params;
    const configPath = path.join(PROJECT_DIR, id, 'config.json');
    const config = await fs.readJson(configPath);

    generateAllVoicesInternal(id, config)
      .then(freshConfig => {
        // Already handled inside generateAllVoicesInternal
      })
      .catch(err => {
        logError('Voice-all error: ' + err.message);
        setProgress(id, 'error', err.message, 0).catch(() => {});
      });

    res.json({ success: true, status: 'voice_generating', message: '正在批量生成配音...' });
  } catch (err) {
    logError('Voice-all endpoint error: ' + err.message);
    res.status(500).json({ error: err.message });
  }
});

async function buildRemotionProject(projectId, config, isPreview = false) {
  const projectPath = path.join(PROJECT_DIR, projectId);
  const remotionDir = path.join(projectPath, 'remotion');
  await fs.ensureDir(remotionDir);

  // Remove existing remotion directory to ensure clean copy
  await fs.remove(remotionDir);
  await fs.copy(TEMPLATE_DIR, remotionDir);

  const isPortrait = config.orientation === 'portrait' || (config.orientation !== 'landscape' && config.width < config.height);
  const WIDTH = config.width || (isPortrait ? 1080 : 1920);
  const HEIGHT = config.height || (isPortrait ? 1920 : 1080);
  const FPS = 30;

  // Update Remotion config with dynamic resolution
  const indexTsxPath = path.join(remotionDir, 'src', 'index.tsx');
  let indexTsxContent = await fs.readFile(indexTsxPath, 'utf-8');
  indexTsxContent = indexTsxContent.replace(/width={\d+}/, `width={${WIDTH}}`);
  indexTsxContent = indexTsxContent.replace(/height={\d+}/, `height={${HEIGHT}}`);
  await fs.writeFile(indexTsxPath, indexTsxContent);

  const publicDir = path.join(remotionDir, 'public');
  await fs.ensureDir(publicDir);

  // Copy input.mp4 as original.mp4 when using original video background
  if (config.useOriginalVideoBg) {
    const originalVideoPath = path.join(projectPath, 'input.mp4');
    if (await fs.pathExists(originalVideoPath)) {
      await fs.copy(originalVideoPath, path.join(publicDir, 'original.mp4'));
    }
  }

  for (const seg of config.segments) {
    if (seg.voiceFile) {
      const srcVoice = path.join(projectPath, path.basename(seg.voiceFile));
      if (await fs.pathExists(srcVoice)) {
        await fs.copy(srcVoice, path.join(publicDir, path.basename(seg.voiceFile)));
      }
    }
    // Copy keyframe images (support both old keyFrame string and new keyFrames array)
    const frames = seg.keyFrames || (seg.keyFrame ? [{file: path.basename(seg.keyFrame), enabled: true}] : []);
    for (const kf of frames) {
      if (kf.enabled !== false) {
        const fileName = path.basename(kf.file);
        const srcFrame = path.join(projectPath, 'frames', fileName);
        if (await fs.pathExists(srcFrame)) {
          await fs.copy(srcFrame, path.join(publicDir, fileName));
        }
      }
    }
  }

  // Copy BGM audio
  const bgmSrc = path.join(projectPath, 'bgm.aac');
  if (await fs.pathExists(bgmSrc)) {
    await fs.copy(bgmSrc, path.join(publicDir, 'bgm.aac'));
  }

  let currentFrame = 0;
  const segmentsWithTiming = config.segments.map((seg) => {
    // Auto mode: lock to original segment duration so background video stays in sync
    // Template mode: manual duration is authoritative
    // Auto mode: use the longer of original segment duration and voice audio duration
    // Template mode: use explicit segment duration, fall back to voice duration
    const durSec = config.mode === 'template'
      ? (seg.duration || seg.voiceDuration || 5)
      : Math.max(seg.duration || 5, seg.voiceDuration || 0);
    const durationFrames = Math.round(durSec * FPS);
    // Auto mode uses 0 padding to keep seamless sync with original video
    const padding = config.mode === 'auto' ? 0 : (isPreview ? 5 : 15);
    const start = currentFrame;
    currentFrame += durationFrames + padding;
    return { ...seg, startFrame: start, durationFrames, endFrame: start + durationFrames };
  });

  const totalFrames = currentFrame;

  const constantsTs = `export const GREEN = "${config.globalStyle?.primaryColor || '#76B900'}";
export const GREEN_10 = "rgba(118, 185, 0, 0.10)";
export const GREEN_20 = "rgba(118, 185, 0, 0.20)";
export const GREEN_30 = "rgba(118, 185, 0, 0.30)";
export const GREEN_40 = "rgba(118, 185, 0, 0.40)";
export const GREEN_60 = "rgba(118, 185, 0, 0.60)";
export const DARK = "rgba(8, 14, 4, 0.95)";
export const WHITE = "#ffffff";
export const CODE_BG = "rgba(0, 0, 0, 0.82)";
export const BG_COLOR = "${config.globalStyle?.backgroundColor || '#040802'}";
export const FPS = ${FPS};
export const WIDTH = ${WIDTH};
export const HEIGHT = ${HEIGHT};
export const TOTAL_FRAMES = ${totalFrames};
`;
  await fs.writeFile(path.join(remotionDir, 'src', 'constants.ts'), constantsTs);

  const bgmExists = await fs.pathExists(path.join(projectPath, 'bgm.aac'));
  const compositionCode = generateCompositionCode(config, segmentsWithTiming, isPortrait, isPreview, bgmExists);
  await fs.writeFile(path.join(remotionDir, 'src', 'VideoComposition.tsx'), compositionCode);

  return { remotionDir, totalFrames };
}

function generateCompositionCode(config, segments, isPortrait, isPreview, hasBgm = false) {
  return generateAutoCompositionCode(config, segments, isPortrait, isPreview, hasBgm);
}

function generateAutoCompositionCode(config, segments, isPortrait, isPreview, hasBgm = false) {
  const segComponents = segments.map((seg, i) => {
    const voiceFileName = seg.voiceFile ? path.basename(seg.voiceFile) : null;

    // Get enabled keyframes (backward compat with old keyFrame string)
    const enabledFrames = (seg.keyFrames || (seg.keyFrame ? [{file: path.basename(seg.keyFrame), time: 0, enabled: true}] : []))
      .filter(kf => kf.enabled !== false);
    const hasFrames = enabledFrames.length > 0;
    const frameFileName = hasFrames ? enabledFrames[0].file : null;

    const isLast = i === segments.length - 1;
    const padding = config.mode === 'auto' ? 0 : (isPreview ? 5 : 15);
    const isOutro = i === segments.length - 1;
    const isIntro = i === 0;

    // Prefer seg.title / seg.lines when present, else derive from subtitle
    const segTitle = seg.title || (seg.subtitle || '').slice(0, 20);
    const segLines = (seg.lines && seg.lines.length > 0)
      ? seg.lines
      : (seg.subtitle || '').split(/[。，！？\n]/).filter(l => l.trim()).slice(0, 3);

    // Auto mode: intelligently choose visual effect based on position and resources
    let chosenEffect = seg.effect || seg.prompt?.effect || 'content-card';
    if (config.mode === 'auto') {
      if (isIntro || isOutro) {
        chosenEffect = 'glitch-title';
      } else if (hasFrames) {
        chosenEffect = 'frame-show';
      } else {
        chosenEffect = 'content-card';
      }
    }

    let visualComponent = '';
    if (config.mode !== 'auto') {
      // Template mode: use full visual text overlays
      if (chosenEffect === 'glitch-title') {
        const mainText = escapeJs(segTitle);
        let subtextProp = '';
        if (seg.lines && seg.lines[0]) subtextProp = ` subtext="${escapeJs(seg.lines[0])}"`;
        else if (isIntro) subtextProp = ` subtext="${escapeJs(config.title || '开场介绍')}"`;
        else if (isOutro) subtextProp = ` subtext="${escapeJs('感谢观看')}"`;
        visualComponent = `<GlitchTitle text="${mainText}"${subtextProp} startFrame={0} />`;
      } else if (chosenEffect === 'highlight') {
        const keyword = escapeJs(segTitle || (seg.subtitle || '').slice(0, 12));
        visualComponent = `<HighlightPulse text="${keyword}" startFrame={0} />`;
      } else if (chosenEffect === 'code-block') {
        const codeLines = segLines.slice(0, 4);
        visualComponent = `<CodeBlock lines={${JSON.stringify(codeLines)}} startFrame={0} />`;
      } else if (chosenEffect === 'frame-show') {
        visualComponent = `<FrameShow title="${escapeJs(segTitle)}" lines={${JSON.stringify(segLines.slice(0, 3))}} startFrame={0} />`;
      } else {
        visualComponent = `<ContentCard title="${escapeJs(segTitle)}" lines={${JSON.stringify(segLines.slice(0, 3))}} startFrame={0} />`;
      }
    }
    // Auto mode: no middle text overlays — only keyframe image + bottom subtitle

    // Keyframe image placement — cycle through multiple keyframes in auto mode
    const effects = ['fade', 'slide-right', 'zoom', 'slide-left', 'scale'];
    let imageComponent = '';
    if (config.mode === 'auto' && enabledFrames.length > 1) {
      // Cycle through multiple keyframes within the segment duration
      const framesPerImage = Math.floor(seg.durationFrames / enabledFrames.length);
      imageComponent = enabledFrames.map((kf, idx) => {
        const from = idx * framesPerImage;
        const dur = (idx === enabledFrames.length - 1)
          ? seg.durationFrames - from
          : framesPerImage;
        const effect = effects[idx % effects.length];
        const fileName = path.basename(kf.file);
        return `<Sequence from={${from}} durationInFrames={${dur}}><KeyFrameImage src={staticFile("${fileName}")} effect="${effect}" style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:6,opacity:1}} startFrame={0} /></Sequence>`;
      }).join('\n');
    } else if (config.mode === 'auto' && enabledFrames.length === 1) {
      // Single keyframe: fullscreen whole segment
      const fileName = path.basename(enabledFrames[0].file);
      imageComponent = `<KeyFrameImage src={staticFile("${fileName}")} effect="fade" style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:6,opacity:1}} startFrame={0} />`;
    } else if (frameFileName && seg.useKeyFrame !== false) {
      // Template mode keyframe placement
      if (chosenEffect === 'frame-show') {
        imageComponent = `<KeyFrameImage src={staticFile("${frameFileName}")} style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:6,opacity:0.85}} startFrame={0} />`;
      } else if (chosenEffect === 'image-show' || chosenEffect === 'glitch-title') {
        imageComponent = `<KeyFrameImage src={staticFile("${frameFileName}")} style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:5,opacity:0.45}} startFrame={0} />`;
      } else if (chosenEffect === 'content-card' || chosenEffect === 'code-block') {
        imageComponent = `<KeyFrameImage src={staticFile("${frameFileName}")} style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:5,opacity:0.35}} startFrame={0} />`;
      } else {
        imageComponent = `<KeyFrameImage src={staticFile("${frameFileName}")} style={{position:'absolute',top:0,left:0,width:'100%',height:'100%',objectFit:'cover',zIndex:5,opacity:0.4}} startFrame={0} />`;
      }
    }

    const audioPart = voiceFileName
      ? `<Sequence from={0} durationInFrames={${seg.durationFrames}}><Audio src={staticFile("${voiceFileName}")} /></Sequence>`
      : '';

    const stepCount = config.stepIndicator?.type === 'fixed' ? config.stepIndicator.count : segments.length;
    const activeIndex = config.stepIndicator?.type === 'fixed' ? Math.min(i, config.stepIndicator.count - 1) : i;

    return `
      <Sequence from={${seg.startFrame}} durationInFrames={${seg.durationFrames + (isLast ? 0 : padding)}}>
        <StepIndicator steps={${stepCount}} activeIndex={${activeIndex}} />
        <ShockwaveRing startFrame={0} />
        ${visualComponent}
        ${imageComponent}
        <Subtitle text="${escapeJs(seg.subtitle || '')}" startFrame={15} endFrame={${seg.durationFrames - 15}} />
        ${audioPart}
      </Sequence>`;
  }).join('\n');

  const fontSize = isPortrait ? 72 : 56;
  const subFontSize = isPortrait ? 30 : 24;
  const cardTitleSize = isPortrait ? 34 : 28;
  const cardLineSize = isPortrait ? 26 : 22;

  return `import React, { useMemo } from "react";
import {
  AbsoluteFill, Audio, interpolate, spring, useCurrentFrame,
  useVideoConfig, Sequence, staticFile, Img, Video,
} from "remotion";
import {
  GREEN, GREEN_10, GREEN_20, GREEN_30, GREEN_40, GREEN_60,
  BG_COLOR, WHITE, FPS, WIDTH, HEIGHT, TOTAL_FRAMES,
} from "./constants";

// ── Animated Background (tech aesthetic without original video) ──
const AnimatedBG: React.FC = () => {
  const frame = useCurrentFrame();
  const gridOffset = (frame * 0.5) % 60;
  const orbPositions = useMemo(() => [
    { x: WIDTH * 0.2, y: HEIGHT * 0.3, r: 300, dx: 0.3, dy: 0.2 },
    { x: WIDTH * 0.8, y: HEIGHT * 0.7, r: 400, dx: -0.2, dy: 0.3 },
    { x: WIDTH * 0.5, y: HEIGHT * 0.9, r: 250, dx: 0.15, dy: -0.25 },
  ], []);

  return (
    <AbsoluteFill style={{ backgroundColor: BG_COLOR, overflow: "hidden", zIndex: 0 }}>
      <svg width={WIDTH} height={HEIGHT} style={{ position: "absolute" }}>
        <defs><pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse">
          <path d="M 60 0 L 0 0 0 60" fill="none" stroke={GREEN_10} strokeWidth="1" />
        </pattern></defs>
        <rect width={WIDTH} height={HEIGHT} fill="url(#grid)" style={{ transform: \`translateY(\${gridOffset}px)\` }} />
      </svg>
      {orbPositions.map((orb, i) => {
        const ox = (orb.x + frame * orb.dx) % (WIDTH + 200) - 100;
        const oy = (orb.y + frame * orb.dy) % (HEIGHT + 200) - 100;
        return (
          <div key={i} style={{
            position: "absolute", left: ox - orb.r / 2, top: oy - orb.r / 2,
            width: orb.r, height: orb.r, borderRadius: "50%",
            background: \`radial-gradient(circle, \${GREEN_10} 0%, transparent 70%)\`,
            filter: "blur(40px)",
          }} />
        );
      })}
      <div style={{
        position: "absolute", inset: 0,
        background: \`radial-gradient(ellipse at center, transparent 40%, \${BG_COLOR} 90%)\`,
        pointerEvents: "none",
      }} />
    </AbsoluteFill>
  );
};

// ── Original Video Background (template mode with uploaded video) ──
const OriginalVideoBG: React.FC = () => {
  return (
    <AbsoluteFill style={{ zIndex: 0, backgroundColor: BG_COLOR }}>
      <Video
        src={staticFile("original.mp4")}
        muted
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          opacity: 0.85,
        }}
      />
      {/* Green tint overlay to unify aesthetic */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: \`linear-gradient(180deg, \${BG_COLOR}aa 0%, transparent 30%, transparent 70%, \${BG_COLOR}aa 100%)\`,
          mixBlendMode: "multiply",
        }}
      />
      {/* Edge vignette */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: \`radial-gradient(ellipse at center, transparent 50%, \${BG_COLOR} 95%)\`,
          pointerEvents: "none",
        }}
      />
    </AbsoluteFill>
  );
};

// ── Grid Overlay ─────────────────────────────────────────────────────────
const GridOverlay: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const gridOffset = (frame * 0.5) % 60;
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 1, opacity: 0.12, pointerEvents: "none" }}>
      <svg width={width} height={height}>
        <defs><pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse">
          <path d="M 60 0 L 0 0 0 60" fill="none" stroke={GREEN_10} strokeWidth="1" />
        </pattern></defs>
        <rect width={width} height={height} fill="url(#grid)" style={{ transform: \`translateY(\${gridOffset}px)\` }} />
      </svg>
    </div>
  );
};

// ── Matrix Rain ──────────────────────────────────────────────────────────
const MatrixRain: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const columns = 20;
  const charSize = 40;
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split("");
  const drops = useMemo(() => {
    return Array.from({ length: columns }).map((_, i) => ({
      x: (width / columns) * i + (width / columns) / 2,
      speed: 2 + Math.random() * 4,
      offset: Math.random() * 100,
      length: 5 + Math.floor(Math.random() * 10),
    }));
  }, [width]);
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 2, opacity: 0.1, pointerEvents: "none", fontFamily: "monospace", fontSize: charSize, color: GREEN, overflow: "hidden" }}>
      {drops.map((drop, i) => {
        const y = ((frame * drop.speed + drop.offset) % (height + 200)) - 100;
        return (
          <div key={i}>
            {Array.from({ length: drop.length }).map((_, j) => {
              const cy = y - j * charSize;
              const opacity = 1 - j / drop.length;
              if (cy < -charSize || cy > height) return null;
              const char = chars[(i * 7 + j * 13 + Math.floor(frame / 3)) % chars.length];
              return (
                <div key={j} style={{ position: "absolute", left: drop.x, top: cy, opacity, textShadow: \`0 0 8px \${GREEN}\` }}>
                  {char}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

// ── Laser Sweep ──────────────────────────────────────────────────────────
const LaserSweep: React.FC = () => {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const cycle = frame % 180;
  const y = interpolate(cycle, [0, 90, 180], [-20, height + 20, -20]);
  const opacity = interpolate(cycle, [0, 45, 90, 135, 180], [0, 0.25, 0, 0.25, 0]);
  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: y, height: 4, background: \`linear-gradient(90deg, transparent, \${GREEN}, transparent)\`, boxShadow: \`0 0 20px \${GREEN}, 0 0 40px \${GREEN_40}\`, opacity, zIndex: 4, pointerEvents: "none" }} />
  );
};

// ── Glitch Title (intro / outro / emotional peaks) ───────────────────────
const GlitchTitle: React.FC<{ text: string; subtext?: string; startFrame: number }> = ({ text, subtext, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;
  const s = spring({ frame: rel, fps, config: { damping: 10, stiffness: 120, mass: 1.2 } });
  const rotateX = interpolate(s, [0, 0.4, 1], [90, -10, 0]);
  const scale = interpolate(s, [0, 0.5, 1], [0.8, 1.05, 1]);
  const opacity = interpolate(s, [0, 0.3, 1], [0, 1, 1]);
  const gCycle = rel % 55;
  const isGlitch = gCycle > 42 && gCycle < 50;
  const gIntensity = interpolate(rel, [0, 30], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const rgbShift = isGlitch ? 6 * gIntensity : 0;
  return (
    <div style={{ position: "absolute", top: "22%", width: "100%", textAlign: "center", zIndex: 15, perspective: "800px", opacity }}>
      <div style={{ transform: \`rotateX(\${rotateX}deg) scale(\${scale})\`, transformStyle: "preserve-3d" }}>
        <div style={{ position: "absolute", color: "#ff0000", left: rgbShift, width: "100%", fontSize: ${fontSize}, fontWeight: 900, letterSpacing: "4px", textShadow: \`0 0 20px \${GREEN_40}\`, fontFamily: "'Inter', sans-serif" }}>{text}</div>
        <div style={{ position: "absolute", color: "#00ffff", left: -rgbShift, width: "100%", fontSize: ${fontSize}, fontWeight: 900, letterSpacing: "4px", textShadow: \`0 0 20px \${GREEN_40}\`, fontFamily: "'Inter', sans-serif" }}>{text}</div>
        <div style={{ position: "relative", color: WHITE, fontSize: ${fontSize}, fontWeight: 900, letterSpacing: "4px", textShadow: \`0 0 30px \${GREEN_60}, 0 0 60px \${GREEN_20}\`, fontFamily: "'Inter', sans-serif" }}>{text}</div>
        {subtext && (
          <div style={{ marginTop: 24, color: GREEN, fontSize: 32, fontWeight: 600, letterSpacing: "2px", opacity: interpolate(s, [0.2, 0.8], [0, 1]) }}>
            {subtext}
          </div>
        )}
      </div>
    </div>
  );
};

// ── Highlight Pulse (emphasis / contrast moments) ────────────────────────
const HighlightPulse: React.FC<{ text: string; startFrame: number }> = ({ text, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;
  const s = spring({ frame: rel, fps, config: { damping: 8, stiffness: 90, mass: 1.0 } });
  const scale = interpolate(s, [0, 1], [1, 1.15]);
  const opacity = interpolate(s, [0, 0.3, 1], [0, 1, 1]);
  // Particle burst at start
  const particles = useMemo(() => Array.from({ length: 24 }).map((_, i) => ({
    angle: (i / 24) * Math.PI * 2,
    speed: 2 + Math.random() * 3,
    dist: 60 + Math.random() * 120,
  })), []);
  return (
    <div style={{ position: "absolute", top: "30%", width: "100%", textAlign: "center", zIndex: 15, opacity }}>
      <div style={{ transform: \`scale(\${scale})\`, transition: "none" }}>
        <div style={{ color: GREEN, fontSize: 56, fontWeight: 900, letterSpacing: "3px", textShadow: \`0 0 20px \${GREEN_40}, 0 0 40px \${GREEN_20}\`, fontFamily: "'Inter', sans-serif" }}>{text}</div>
      </div>
      {particles.map((p, i) => {
        const t = Math.max(0, rel - i * 0.5);
        const px = Math.cos(p.angle) * Math.min(t * p.speed, p.dist);
        const py = Math.sin(p.angle) * Math.min(t * p.speed, p.dist);
        const po = Math.max(0, 1 - t / 40);
        return (
          <div key={i} style={{ position: "absolute", left: \`calc(50% + \${px}px)\`, top: \`calc(50% + \${py}px)\`, width: 4, height: 4, borderRadius: "50%", background: GREEN, opacity: po, boxShadow: \`0 0 6px \${GREEN}\` }} />
        );
      })}
    </div>
  );
};

// ── Code Block (terminal / tutorial steps) ───────────────────────────────
const CodeBlock: React.FC<{ lines: string[]; startFrame: number }> = ({ lines, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;
  const s = spring({ frame: rel, fps, config: { damping: 14, stiffness: 80, mass: 0.9 } });
  const opacity = interpolate(s, [0, 0.4], [0, 1]);
  return (
    <div style={{ position: "absolute", top: "30%", left: "8%", right: "8%", zIndex: 15, opacity }}>
      <div style={{ background: "rgba(0, 0, 0, 0.82)", borderRadius: 12, border: \`1px solid \${GREEN_20}\`, padding: "24px 32px", boxShadow: \`0 0 30px \${GREEN_10}, inset 0 0 30px \${GREEN_10}\` }}>
        {/* Scanline texture */}
        <div style={{ position: "absolute", inset: 0, opacity: 0.03, background: \`repeating-linear-gradient(0deg, transparent, transparent 2px, \${GREEN} 2px, \${GREEN} 4px)\`, pointerEvents: "none", borderRadius: 12 }} />
        {lines.map((line, i) => {
          const charDelay = i * 30;
          const lineOp = interpolate(rel - charDelay, [0, 15], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
          const isCode = i % 2 === 0;
          return (
            <div key={i} style={{ color: isCode ? GREEN : WHITE, fontSize: 28, lineHeight: 1.6, fontFamily: "'SF Mono', 'Fira Code', monospace", marginBottom: 8, opacity: lineOp }}>
              {isCode ? "> " : ""}{line}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ── Step Indicator ───────────────────────────────────────────────────────
const StepIndicator: React.FC<{ steps: number; activeIndex: number }> = ({ steps, activeIndex }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ position: "absolute", top: 80, width: "100%", display: "flex", justifyContent: "center", gap: 16, zIndex: 20 }}>
      {Array.from({ length: steps }).map((_, i) => {
        const isActive = i === activeIndex;
        const pulse = isActive ? spring({ frame, fps, config: { damping: 8, stiffness: 100 } }) : 0;
        const ringScale = interpolate(pulse, [0, 1], [1, 1.6]);
        const ringOpacity = interpolate(pulse, [0, 1], [0.6, 0]);
        return (
          <div key={i} style={{ position: "relative", width: 16, height: 16 }}>
            {isActive && <div style={{ position: "absolute", inset: -4, borderRadius: "50%", border: \`2px solid \${GREEN}\`, transform: \`scale(\${ringScale})\`, opacity: ringOpacity }} />}
            <div style={{ width: 16, height: 16, borderRadius: "50%", backgroundColor: isActive ? GREEN : GREEN_20, boxShadow: isActive ? \`0 0 12px \${GREEN}, 0 0 24px \${GREEN_40}\` : "none" }} />
          </div>
        );
      })}
    </div>
  );
};

// ── Content Card ─────────────────────────────────────────────────────────
const ContentCard: React.FC<{ title: string; lines: string[]; startFrame: number }> = ({ title, lines, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;
  const s = spring({ frame: rel, fps, config: { damping: 12, stiffness: 100, mass: 0.8 } });
  const translateY = interpolate(s, [0, 1], [60, 0]);
  const opacity = interpolate(s, [0, 0.5], [0, 1]);
  return (
    <div style={{ position: "absolute", top: "35%", left: "8%", right: "8%", zIndex: 15, transform: \`translateY(\${translateY}px)\`, opacity }}>
      <div style={{ background: "rgba(0, 0, 0, 0.55)", backdropFilter: "blur(12px)", borderRadius: 16, border: \`1px solid \${GREEN_20}\`, padding: "28px 36px", boxShadow: \`0 0 40px \${GREEN_10}, inset 0 0 40px \${GREEN_10}\` }}>
        <div style={{ color: GREEN, fontSize: ${cardTitleSize}, fontWeight: 700, marginBottom: 16, textShadow: \`0 0 10px \${GREEN_40}\`, fontFamily: "'Inter', sans-serif" }}>{title}</div>
        {lines.map((line, i) => {
          const lineDelay = i * 8;
          const lineOp = interpolate(rel - 20 - lineDelay, [0, 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
          return (
            <div key={i} style={{ color: WHITE, fontSize: ${cardLineSize}, lineHeight: 1.6, marginBottom: 10, opacity: lineOp, fontFamily: "'Inter', 'Noto Sans SC', sans-serif" }}>{line}</div>
          );
        })}
      </div>
    </div>
  );
};

// ── Frame Show (extracted keyframe as main content) ──────────────────────
const FrameShow: React.FC<{ title: string; lines: string[]; startFrame: number }> = ({ title, lines, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;
  const s = spring({ frame: rel, fps, config: { damping: 12, stiffness: 100, mass: 0.8 } });
  const opacity = interpolate(s, [0, 0.5], [0, 1]);
  const translateY = interpolate(s, [0, 1], [30, 0]);
  return (
    <div style={{ position: "absolute", top: "64%", left: "10%", right: "10%", zIndex: 15, opacity, transform: \`translateY(\${translateY}px)\` }}>
      <div style={{ background: "rgba(0, 0, 0, 0.6)", backdropFilter: "blur(12px)", borderRadius: 12, border: \`1px solid \${GREEN_20}\`, padding: "16px 24px", boxShadow: \`0 0 30px \${GREEN_10}\` }}>
        <div style={{ color: GREEN, fontSize: ${cardTitleSize}, fontWeight: 700, marginBottom: 8, textShadow: \`0 0 10px \${GREEN_40}\`, fontFamily: "'Inter', sans-serif" }}>{title}</div>
        {lines.map((line, i) => {
          const lineDelay = i * 6;
          const lineOp = interpolate(rel - 15 - lineDelay, [0, 8], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
          return (
            <div key={i} style={{ color: WHITE, fontSize: ${cardLineSize}, lineHeight: 1.5, opacity: lineOp, fontFamily: "'Inter', 'Noto Sans SC', sans-serif" }}>{line}</div>
          );
        })}
      </div>
    </div>
  );
};

// ── Subtitle ─────────────────────────────────────────────────────────────
const Subtitle: React.FC<{ text: string; startFrame: number; endFrame: number }> = ({ text, startFrame, endFrame }) => {
  const frame = useCurrentFrame();
  const relStart = frame - startFrame;
  const relEnd = endFrame - frame;
  const opacity = Math.min(
    interpolate(relStart, [0, 12], [0, 1], { extrapolateLeft: "clamp" }),
    interpolate(relEnd, [0, 12], [0, 1], { extrapolateLeft: "clamp" })
  );
  return (
    <div style={{ position: "absolute", bottom: 100, left: "5%", right: "5%", zIndex: 50, textAlign: "center", opacity }}>
      <div style={{ display: "inline-block", background: "rgba(0, 0, 0, 0.6)", backdropFilter: "blur(12px)", borderRadius: 12, padding: "12px 24px", color: WHITE, fontSize: ${subFontSize}, fontWeight: 500, lineHeight: 1.5, textShadow: "0 2px 8px rgba(0,0,0,0.8)", fontFamily: "'Inter', 'Noto Sans SC', sans-serif", border: \`1px solid \${GREEN_20}\` }}>{text}</div>
    </div>
  );
};

// ── KeyFrame Image with Animation ───────────────────────────────────────
const KeyFrameImage: React.FC<{ src: string; style: React.CSSProperties; startFrame: number; effect?: string }> = ({ src, style, startFrame, effect }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;

  const s = spring({ frame: rel, fps, config: { damping: 15, stiffness: 80, mass: 1 } });
  const opacity = interpolate(s, [0, 0.5], [0, 1]);

  let transform = 'none';
  if (effect === 'slide-right') {
    const tx = interpolate(s, [0, 1], [120, 0]);
    transform = \`translateX(\${tx}px)\`;
  } else if (effect === 'slide-left') {
    const tx = interpolate(s, [0, 1], [-120, 0]);
    transform = \`translateX(\${tx}px)\`;
  } else if (effect === 'zoom') {
    const sc = interpolate(s, [0, 1], [0.3, 1.0]);
    transform = \`scale(\${sc})\`;
  } else if (effect === 'fade') {
    // Pure fade, no transform
  } else {
    // default 'scale': current spring with rotation + lift
    const sc = interpolate(s, [0, 1], [0.5, 1.05]);
    const rotate = interpolate(s, [0, 1], [-15, 0]);
    const ty = interpolate(s, [0, 1], [50, 0]);
    transform = \`scale(\${sc}) rotate(\${rotate}deg) translateY(\${ty}px)\`;
  }

  return (
    <div style={{ ...style, transform, opacity, transition: "none" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "inherit" }} />
    </div>
  );
};

// ── Shockwave Ring ───────────────────────────────────────────────────────
const ShockwaveRing: React.FC<{ startFrame: number }> = ({ startFrame }) => {
  const frame = useCurrentFrame();
  const rel = frame - startFrame;
  if (rel < 0 || rel > 60) return null;
  const progress = interpolate(rel, [0, 60], [0, 1]);
  const scale = 1 + progress * 4;
  const opacity = 1 - progress;
  return (
    <div style={{ position: "absolute", top: "50%", left: "50%", width: 200, height: 200, marginLeft: -100, marginTop: -100, borderRadius: "50%", border: \`3px solid \${GREEN}\`, transform: \`scale(\${scale})\`, opacity, zIndex: 5, pointerEvents: "none" }} />
  );
};

export const VideoComposition: React.FC = () => {
  return (
    <AbsoluteFill>
      {/* Base layer */}
      ${config.useOriginalVideoBg ? '<OriginalVideoBG />' : '<AnimatedBG />'}

      {/* Global effect overlays (present in every frame) */}
      <GridOverlay />
      <MatrixRain />
      <LaserSweep />

      {/* Segments */}
      ${segComponents}

      {/* BGM removed — only generated voice audio plays */}
    </AbsoluteFill>
  );
};

export { TOTAL_FRAMES };
`;
}

function escapeJs(str) {
  return (str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function runRenderWithProgress(projectId, cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['remotion', 'render', ...args], { cwd, shell: false });
    let lastPercent = 0;
    let hasFrameOutput = false;

    // Fallback progress timer: increment slowly if no frame output detected
    const updateInterval = setInterval(async () => {
      if (!hasFrameOutput && lastPercent < 90) {
        lastPercent = Math.min(lastPercent + 1, 90);
        await setProgress(projectId, 'render', `正在渲染... ${lastPercent}%`, lastPercent).catch(() => {});
      }
    }, 4000);

    const onData = (data) => {
      const str = data.toString();
      // Remotion outputs: "Rendered 45/1063, time remaining: 1m 30s"
      const match = str.match(/Rendered\s+(\d+)\/(\d+)/);
      if (match) {
        hasFrameOutput = true;
        const current = parseInt(match[1], 10);
        const total = parseInt(match[2], 10);
        const pct = Math.round((current / total) * 100);
        lastPercent = pct;
        setProgress(projectId, 'render', `正在渲染... ${pct}%`, pct).catch(() => {});
      }
    };

    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('close', (code) => {
      clearInterval(updateInterval);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Remotion render exited with code ${code}`));
      }
    });

    child.on('error', (err) => {
      clearInterval(updateInterval);
      reject(err);
    });
  });
}

async function runPreviewRender(id) {
  const configPath = path.join(PROJECT_DIR, id, 'config.json');
  log(`[${id}] 开始渲染预览视频...`);
  let config = await fs.readJson(configPath);
  config.renderStatus = 'preview_rendering';
  await fs.writeJson(configPath, config, { spaces: 2 });
  await setProgress(id, 'preview', '正在渲染预览视频...', 0);
  log(`[${id}] 构建 Remotion 项目...`);

  const { remotionDir, totalFrames } = await buildRemotionProject(id, config, true);
  log(`[${id}] Remotion 项目构建完成，总帧数: ${totalFrames}`);
  const outPath = path.join(PROJECT_DIR, id, 'preview.mp4');
  const args = ['src/index.tsx', 'VideoComposition', outPath];
  log(`[${id}] 开始渲染预览视频...`);

  await runRenderWithProgress(id, remotionDir, args);
  log(`[${id}] 预览渲染完成`);
  const updatedConfig = await fs.readJson(configPath);
  updatedConfig.renderStatus = 'preview_done';
  updatedConfig.previewVideo = `/projects/${id}/preview.mp4`;
  await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
  await setProgress(id, 'idle', '预览渲染完成', 100);
}

app.post('/api/projects/:id/preview', async (req, res) => {
  try {
    const { id } = req.params;
    const configPath = path.join(PROJECT_DIR, id, 'config.json');
    const config = await fs.readJson(configPath);

    const missingVoices = config.segments.filter(s => !s.voiceFile && (s.voiceText || s.subtitle));
    if (missingVoices.length > 0) {
      log(`[${id}] 发现 ${missingVoices.length} 个片段缺少配音，先批量生成配音...`);
      config.renderStatus = 'voice_generating';
      await fs.writeJson(configPath, config, { spaces: 2 });
      await setProgress(id, 'voice-all', `正在生成 ${missingVoices.length} 个片段的配音...`, 0);

      // Background chain: voice → build → render
      generateAllVoicesInternal(id, config)
        .then(() => runPreviewRender(id))
        .catch(async err => {
          logError(`[${id}] 预览流程出错: ` + err.message);
          const updatedConfig = await fs.readJson(configPath);
          updatedConfig.renderStatus = 'error';
          await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
          await setProgress(id, 'error', err.message, 0);
        });

      res.json({ success: true, status: 'voice_generating', message: `正在生成 ${missingVoices.length} 个片段的配音...` });
    } else {
      // Voices ready, render directly
      runPreviewRender(id).catch(async err => {
        logError(`[${id}] 预览渲染出错: ` + err.message);
        const updatedConfig = await fs.readJson(configPath);
        updatedConfig.renderStatus = 'error';
        await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
        await setProgress(id, 'error', err.message, 0);
      });
      res.json({ success: true, status: 'preview_rendering', message: '预览渲染中...' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function runFinalRender(id) {
  const configPath = path.join(PROJECT_DIR, id, 'config.json');
  log(`[${id}] 开始生成最终视频...`);
  let config = await fs.readJson(configPath);
  config.renderStatus = 'rendering';
  await fs.writeJson(configPath, config, { spaces: 2 });
  await setProgress(id, 'render', '正在生成最终视频...', 0);
  log(`[${id}] 构建 Remotion 项目...`);

  const { remotionDir, totalFrames } = await buildRemotionProject(id, config, false);
  log(`[${id}] Remotion 项目构建完成，总帧数: ${totalFrames}`);
  const outPath = path.join(PROJECT_DIR, id, 'output.mp4');
  const args = ['src/index.tsx', 'VideoComposition', outPath];
  log(`[${id}] 开始渲染最终视频...`);

  await runRenderWithProgress(id, remotionDir, args);
  log(`[${id}] 最终视频渲染完成`);
  const updatedConfig = await fs.readJson(configPath);
  updatedConfig.renderStatus = 'done';
  updatedConfig.outputVideo = `/projects/${id}/output.mp4`;
  await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
  await setProgress(id, 'idle', '视频生成完成', 100);
}

app.post('/api/projects/:id/render', async (req, res) => {
  try {
    const { id } = req.params;
    const configPath = path.join(PROJECT_DIR, id, 'config.json');
    const config = await fs.readJson(configPath);

    const missingVoices = config.segments.filter(s => !s.voiceFile && (s.voiceText || s.subtitle));
    if (missingVoices.length > 0) {
      log(`[${id}] 发现 ${missingVoices.length} 个片段缺少配音，先批量生成配音...`);
      config.renderStatus = 'voice_generating';
      await fs.writeJson(configPath, config, { spaces: 2 });
      await setProgress(id, 'voice-all', `正在生成 ${missingVoices.length} 个片段的配音...`, 0);

      // Background chain: voice -> build -> render
      generateAllVoicesInternal(id, config)
        .then(() => runFinalRender(id))
        .catch(async err => {
          logError(`[${id}] 最终渲染流程出错: ` + err.message);
          const updatedConfig = await fs.readJson(configPath);
          updatedConfig.renderStatus = 'error';
          await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
          await setProgress(id, 'error', err.message, 0);
        });

      res.json({ success: true, status: 'voice_generating', message: `正在生成 ${missingVoices.length} 个片段的配音...` });
    } else {
      // Voices ready, render directly
      runFinalRender(id).catch(async err => {
        logError(`[${id}] 最终渲染出错: ` + err.message);
        const updatedConfig = await fs.readJson(configPath);
        updatedConfig.renderStatus = 'error';
        await fs.writeJson(configPath, updatedConfig, { spaces: 2 });
        await setProgress(id, 'error', err.message, 0);
      });
      res.json({ success: true, status: 'rendering', message: '视频生成中...' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const progress = await getProgress(id);
    const configPath = path.join(PROJECT_DIR, id, 'config.json');
    let config = null;
    if (await fs.pathExists(configPath)) {
      config = await fs.readJson(configPath);
    }
    res.json({
      status: config?.renderStatus || 'analyzing',
      progress,
      previewVideo: config?.previewVideo,
      outputVideo: config?.outputVideo
    });
  } catch (err) {
    logError('Status endpoint error: ' + err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects', async (req, res) => {
  try {
    const dirs = await fs.readdir(PROJECT_DIR);
    const projects = [];
    for (const dir of dirs) {
      const configPath = path.join(PROJECT_DIR, dir, 'config.json');
      if (await fs.pathExists(configPath)) {
        const config = await fs.readJson(configPath);
        projects.push({ id: config.id, title: config.title, status: config.renderStatus, duration: config.duration, orientation: config.orientation });
      }
    }
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── SERVE STATIC FRONTEND ────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'dist')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(PORT, () => {
  log(`========================================`);
  log(`AI视频编辑器已启动`);
  log(`服务器地址: http://localhost:${PORT}`);
  log(`========================================`);
});
