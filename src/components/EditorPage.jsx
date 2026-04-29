import React, { useState, useEffect, useRef } from 'react'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { api } from '../api'

export default function EditorPage() {
  const { projectId } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const isAnalyzing = searchParams.get('analyzing') === '1'

  const [project, setProject] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [status, setStatus] = useState('idle')
  const [activeSeg, setActiveSeg] = useState(0)
  const [progress, setProgress] = useState(null)
  const [generatingVoiceSeg, setGeneratingVoiceSeg] = useState(null)

  const statusInterval = useRef(null)

  // Load project and poll progress
  useEffect(() => {
    let interval = null
    if (isAnalyzing) {
      // When coming from upload, wait for analysis to finish before loading project
      setLoading(true)
      setError('')
      interval = setInterval(async () => {
        try {
          const prog = await api.getStatus(projectId)
          setStatus(prog.status)
          if (prog.progress) {
            setProgress(prog.progress)
          }
          if (prog.progress?.stage === 'done') {
            clearInterval(interval)
            interval = null
            await loadProject()
            // Start continuous polling for render/voice progress
            statusInterval.current = setInterval(() => {
              pollProgress()
            }, 2000)
          } else if (prog.progress?.stage === 'error') {
            clearInterval(interval)
            interval = null
            setError(prog.progress?.message || '分析出错')
            setLoading(false)
          }
        } catch (e) {
          // keep polling
        }
      }, 2000)
    } else {
      // Direct navigation to existing project
      loadProject()

      statusInterval.current = setInterval(() => {
        pollProgress()
      }, 2000)
    }

    return () => {
      if (interval) clearInterval(interval)
      if (statusInterval.current) clearInterval(statusInterval.current)
    }
  }, [projectId])

  const pollProgress = async () => {
    try {
      const prog = await api.getStatus(projectId)
      setStatus(prog.status)
      if (prog.progress) {
        setProgress(prog.progress)
      }
      // Sync newly-rendered video URLs into project state
      if (prog.previewVideo || prog.outputVideo) {
        setProject(prev => {
          if (!prev) return prev
          const next = { ...prev }
          if (prog.previewVideo) next.previewVideo = prog.previewVideo
          if (prog.outputVideo) next.outputVideo = prog.outputVideo
          return next
        })
      }
    } catch (e) {
      // ignore polling errors
    }
  }

  const loadProject = async () => {
    try {
      setLoading(true)
      setError('')
      const p = await api.getProject(projectId)
      setProject(p)
      setStatus(p.renderStatus || 'idle')
      setProgress(null)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const updateField = (field, value) => {
    setProject(prev => ({ ...prev, [field]: value }))
  }

  const updateSegment = (index, updates) => {
    setProject(prev => {
      const segs = [...prev.segments]
      segs[index] = { ...segs[index], ...updates }
      return { ...prev, segments: segs }
    })
  }

  const saveProject = async () => {
    setSaving(true)
    try {
      await api.updateProject(projectId, {
        segments: project.segments,
        orientation: project.orientation,
        title: project.title,
        globalStyle: project.globalStyle,
        mode: project.mode,
        useOriginalVideoBg: project.useOriginalVideoBg,
        stepIndicator: project.stepIndicator,
      })
    } catch (err) {
      setError('保存失败: ' + err.message)
    } finally {
      setSaving(false)
    }
  }

  const generateAllVoices = async () => {
    console.log('generateAllVoices clicked, projectId:', projectId)
    setStatus('voice_generating')
    setRendering(true)
    setError('')
    setProgress({ stage: 'voice-all', message: '正在批量生成配音...', percent: 0 })
    try {
      console.log('Calling api.generateAllVoices...')
      const result = await api.generateAllVoices(projectId)
      console.log('generateAllVoices result:', result)
      await loadProject()
    } catch (err) {
      console.error('generateAllVoices error:', err)
      setError(err.message)
      setStatus('idle')
    } finally {
      setRendering(false)
    }
  }

  const previewVideo = async () => {
    setStatus('preview_rendering')
    setRendering(true)
    setError('')
    setProgress({ stage: 'preview', message: '正在渲染预览视频...', percent: 0 })
    try {
      await api.preview(projectId)
    } catch (err) {
      setError(err.message)
      setRendering(false)
      setStatus('idle')
    }
  }

  const generateVideo = async () => {
    console.log('generateVideo clicked')
    setStatus('rendering')
    setRendering(true)
    setError('')
    setProgress({ stage: 'render', message: '正在生成最终视频...', percent: 0 })
    try {
      await api.render(projectId)
    } catch (err) {
      console.error('generateVideo error:', err)
      setError(err.message)
      setRendering(false)
      setStatus('idle')
    }
  }

  if (loading && !project) return (
    <div style={styles.center}>
      {isAnalyzing ? (
        <AnalyzingProgress progress={progress} />
      ) : (
        <p style={{ color: '#76B900' }}>加载中...</p>
      )}
    </div>
  )

  if (error && !project) return <div style={styles.center}><p style={{ color: '#f55' }}>{error}</p></div>
  if (!project) return null

  const isPortrait = project.orientation === 'portrait'
  const videoUrl = project.previewVideo || project.outputVideo

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0a', color: '#eee' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', borderBottom: '1px solid #222', background: '#111' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <h2 style={{ fontSize: 20, fontWeight: 700, color: '#76B900', cursor: 'pointer' }} onClick={() => navigate('/')}>AI视频编辑器</h2>
          <span style={{ color: '#666', fontSize: 14 }}>{project.title}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 14, color: '#888' }}>{statusText(status)}</span>
          <button onClick={saveProject} disabled={saving} style={{ ...styles.btn, ...styles.btnSecondary }}>
            {saving ? '保存中...' : '保存'}
          </button>
          <button onClick={previewVideo} disabled={rendering || status === 'preview_rendering'} style={{ ...styles.btn, ...styles.btnPrimary }}>
            {status === 'preview_rendering' ? '预览渲染中...' : '预览'}
          </button>
          <button onClick={generateVideo} disabled={rendering || status === 'rendering'} style={{ ...styles.btn, ...styles.btnAccent }}>
            {status === 'rendering' ? '生成中...' : '生成视频'}
          </button>
        </div>
      </div>

      {/* Progress bar for rendering */}
      {(status === 'preview_rendering' || status === 'rendering' || status === 'voice_generating') && (
        <div style={{ padding: '8px 24px', background: '#111', borderBottom: '1px solid #222' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ flex: 1, height: 6, background: '#222', borderRadius: 3, overflow: 'hidden' }}>
              {progress?.percent != null ? (
                <div style={{ width: `${Math.min(progress.percent, 100)}%`, height: '100%', background: '#76B900', borderRadius: 3, transition: 'width 0.3s' }} />
              ) : (
                <div style={{ width: '30%', height: '100%', background: '#76B900', borderRadius: 3, animation: 'indeterminate 1.5s ease-in-out infinite' }} />
              )}
            </div>
            <span style={{ fontSize: 12, color: '#76B900', minWidth: 120, textAlign: 'right' }}>
              {progress?.message || (status === 'preview_rendering' ? '预览渲染准备中...' : status === 'voice_generating' ? '配音生成准备中...' : '视频渲染准备中...')}
            </span>
          </div>
          <style>{`
            @keyframes indeterminate {
              0% { transform: translateX(-100%); }
              100% { transform: translateX(333%); }
            }
          `}</style>
        </div>
      )}

      {error && (
        <div style={{ padding: '10px 24px', background: '#300', color: '#f88', fontSize: 14 }}>{error}</div>
      )}

      <div style={{ display: 'flex', height: 'calc(100vh - 65px)' }}>
        {/* Left: Preview & Settings */}
        <div style={{ width: 420, minWidth: 420, borderRight: '1px solid #222', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Settings */}
          <div style={{ padding: 20, borderBottom: '1px solid #222', overflowY: 'auto' }}>
            <div style={{ marginBottom: 16 }}>
              <label style={styles.label}>视频标题</label>
              <input
                value={project.title || ''}
                onChange={e => updateField('title', e.target.value)}
                style={styles.input}
              />
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={styles.label}>画面方向</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => updateField('orientation', 'landscape')}
                  style={{...styles.orientationBtn, ...(project.orientation === 'landscape' ? styles.orientationActive : {})}}
                >横屏 16:9</button>
                <button
                  onClick={() => updateField('orientation', 'portrait')}
                  style={{...styles.orientationBtn, ...(isPortrait ? styles.orientationActive : {})}}
                >竖屏 9:16</button>
              </div>
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={styles.label}>主题风格</label>
              <select
                value={project.globalStyle?.theme || 'dark-green-tech'}
                onChange={e => updateField('globalStyle', { ...project.globalStyle, theme: e.target.value })}
                style={styles.select}
              >
                <option value="dark-green-tech">暗绿科技风</option>
                <option value="dark-blue">暗蓝科技风</option>
                <option value="minimal">极简白</option>
              </select>
            </div>

            {/* Mode toggle */}
            <div style={{ marginBottom: 16 }}>
              <label style={styles.label}>工作模式</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => updateField('mode', 'auto')}
                  style={{...styles.orientationBtn, ...(project.mode !== 'template' ? styles.orientationActive : {})}}
                >自动分析</button>
                <button
                  onClick={() => updateField('mode', 'template')}
                  style={{...styles.orientationBtn, ...(project.mode === 'template' ? styles.orientationActive : {})}}
                >模板模式</button>
              </div>
            </div>

            {/* Use original video bg */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#888', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!project.useOriginalVideoBg}
                  onChange={e => updateField('useOriginalVideoBg', e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                使用原始视频作为背景
              </label>
            </div>

            {/* Step indicator config */}
            <div style={{ marginBottom: 8 }}>
              <label style={styles.label}>步骤指示器</label>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <button
                  onClick={() => updateField('stepIndicator', { type: 'dynamic' })}
                  style={{...styles.orientationBtn, ...(project.stepIndicator?.type !== 'fixed' ? styles.orientationActive : {})}}
                >动态（跟随片段数）</button>
                <button
                  onClick={() => updateField('stepIndicator', { type: 'fixed', count: project.stepIndicator?.count || 4 })}
                  style={{...styles.orientationBtn, ...(project.stepIndicator?.type === 'fixed' ? styles.orientationActive : {})}}
                >固定数量</button>
              </div>
              {project.stepIndicator?.type === 'fixed' && (
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={project.stepIndicator?.count || 4}
                  onChange={e => updateField('stepIndicator', { type: 'fixed', count: parseInt(e.target.value, 10) || 4 })}
                  style={{ ...styles.input, width: 80 }}
                />
              )}
            </div>
          </div>

          {/* Video Preview */}
          <div style={{ flex: 1, padding: 20, overflowY: 'auto' }}>
            {/* Original Video */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 13, color: '#888', marginBottom: 8, fontWeight: 600 }}>原始视频</div>
              <div style={{ position: 'relative', background: '#000', borderRadius: 12, overflow: 'hidden' }}>
                {project.projectVideo ? (
                  <video src={project.projectVideo} controls style={{ width: '100%', display: 'block', maxHeight: 200 }} />
                ) : (
                  <div style={{ height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#444' }}>
                    暂无原始视频
                  </div>
                )}
              </div>
            </div>

            {/* Generated Video */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 13, color: '#888', marginBottom: 8, fontWeight: 600 }}>生成视频</div>
              <div style={{ position: 'relative', background: '#000', borderRadius: 12, overflow: 'hidden' }}>
                {videoUrl ? (
                  <video src={videoUrl} controls style={{ width: '100%', display: 'block', maxHeight: 200 }} />
                ) : (
                  <div style={{ height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#444' }}>
                    暂无预览视频
                  </div>
                )}
                {(status === 'preview_rendering' || status === 'rendering') && (
                  <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                    <div style={{ fontSize: 14, color: '#76B900', fontWeight: 600 }}>
                      {status === 'preview_rendering' ? '预览视频渲染中...' : '最终视频渲染中...'}
                    </div>
                    <div style={{ fontSize: 12, color: '#888' }}>完成后视频将在此处自动更新</div>
                  </div>
                )}
                {(status === 'preview_done' || status === 'done') && project.previewVideo && (
                  <div style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(118,185,0,0.9)', color: '#000', fontSize: 11, fontWeight: 700, padding: '4px 8px', borderRadius: 4 }}>
                    预览已生成
                  </div>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button onClick={generateAllVoices} disabled={rendering || status === 'voice_generating'} style={{ ...styles.btn, ...styles.btnSecondary, flex: 1 }}>
                {status === 'voice_generating' ? '配音生成中...' : '生成全部配音'}
              </button>
            </div>
          </div>
        </div>

        {/* Right: Timeline & Segments */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Timeline */}
          <div style={{ padding: '16px 24px', borderBottom: '1px solid #222', background: '#111' }}>
            <h3 style={{ fontSize: 14, color: '#888', marginBottom: 12 }}>时间轴</h3>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', height: 48 }}>
              {project.segments.map((seg, i) => {
                const totalDur = project.segments.reduce((s, seg) => s + (seg.duration || 5), 0)
                const pct = ((seg.duration || 5) / totalDur) * 100
                return (
                  <div
                    key={seg.id}
                    onClick={() => setActiveSeg(i)}
                    style={{
                      flex: `0 0 ${pct}%`,
                      height: 40,
                      background: i === activeSeg ? '#76B90030' : '#222',
                      border: i === activeSeg ? '2px solid #76B900' : '1px solid #333',
                      borderRadius: 6,
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'center',
                      padding: '0 4px',
                      overflow: 'hidden',
                      transition: 'all 0.15s',
                    }}
                    title={`${seg.subtitle?.slice(0, 30)}... (${seg.duration?.toFixed(1)}s)`}
                  >
                    <span style={{ fontSize: 10, color: i === activeSeg ? '#76B900' : '#666', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                      {seg.subtitle?.slice(0, 12) || seg.id}
                    </span>
                    <span style={{ fontSize: 9, color: '#555' }}>{(seg.duration || 0).toFixed(1)}s</span>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Segment Editor */}
          <div style={{ flex: 1, overflowY: 'auto', padding: 24 }}>
            <div style={{ maxWidth: 900, margin: '0 auto' }}>
              {project.mode === 'template' && (
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <button
                    onClick={() => {
                      const newSeg = {
                        id: `seg_${Date.now()}`,
                        start: 0,
                        end: 5,
                        duration: 5,
                        title: '',
                        lines: [],
                        subtitle: '',
                        voiceText: '',
                        promptText: '',
                        keyFrames: [],
                        prompt: { effect: 'content-card', description: '', longDescription: '', style: 'dark-green-tech', notes: '' },
                        voiceFile: null,
                      }
                      setProject(prev => ({ ...prev, segments: [...prev.segments, newSeg] }))
                    }}
                    style={{ ...styles.btn, ...styles.btnSecondary }}
                  >
                    + 添加片段
                  </button>
                  {project.segments.length > 1 && (
                    <button
                      onClick={() => {
                        setProject(prev => {
                          const segs = prev.segments.filter((_, idx) => idx !== activeSeg)
                          return { ...prev, segments: segs }
                        })
                        setActiveSeg(Math.max(0, activeSeg - 1))
                      }}
                      style={{ ...styles.btn, ...styles.btnAccent }}
                    >
                      删除当前片段
                    </button>
                  )}
                </div>
              )}
              {project.segments.map((seg, i) => (
                <div
                  key={seg.id}
                  onClick={() => setActiveSeg(i)}
                  style={{
                    border: i === activeSeg ? '1px solid #76B900' : '1px solid #222',
                    borderRadius: 12,
                    padding: 20,
                    marginBottom: 16,
                    background: i === activeSeg ? '#76B90008' : '#111',
                    cursor: 'pointer',
                    transition: 'all 0.15s',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, color: '#76B900', fontWeight: 700, background: '#76B90020', padding: '2px 8px', borderRadius: 4 }}>
                        片段 {i + 1}
                      </span>
                      <span style={{ fontSize: 12, color: '#666' }}>
                        {seg.start?.toFixed(1)}s - {seg.end?.toFixed(1)}s ({seg.duration?.toFixed(1)}s)
                      </span>
                      {seg.voiceFile && (
                        <span style={{ fontSize: 11, color: '#4a4', background: '#4a420', padding: '2px 6px', borderRadius: 4 }}>
                          已配音 {seg.voiceDuration?.toFixed(1)}s
                        </span>
                      )}
                    </div>
                    {(() => {
                      const frames = seg.keyFrames || (seg.keyFrame ? [{file: seg.keyFrame.split('/').pop(), time: 0, enabled: seg.useKeyFrame !== false}] : []);
                      const enabledFrames = frames.filter(kf => kf.enabled !== false).slice(0, 4);
                      return enabledFrames.map((kf, idx) => (
                        <img
                          key={idx}
                          src={`/projects/${projectId}/frames/${kf.file.split('/').pop()}`}
                          alt={`frame ${idx}`}
                          style={{ width: 60, height: 45, objectFit: 'cover', borderRadius: 4, border: '1px solid #333' }}
                        />
                      ));
                    })()}
                  </div>

                  {i === activeSeg && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                      {/* Auto mode: multi-keyframe selector */}
                      {project.mode !== 'template' && (() => {
                        const frames = seg.keyFrames || (seg.keyFrame ? [{file: seg.keyFrame.split('/').pop(), time: 0, enabled: seg.useKeyFrame !== false}] : []);
                        if (frames.length === 0) return null;
                        const allEnabled = frames.every(kf => kf.enabled !== false);
                        const imgUrl = (f) => `/projects/${projectId}/frames/${f.split('/').pop()}`;
                        return (
                          <div style={{ border: '1px solid #333', borderRadius: 10, padding: 14, background: '#0d0d0d' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                              <label style={{ fontSize: 13, color: '#76B900', fontWeight: 700 }}>关键帧图片 ({frames.length}张)</label>
                              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#888', cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={allEnabled}
                                  onChange={e => {
                                    const updated = frames.map(kf => ({...kf, enabled: e.target.checked}));
                                    updateSegment(i, { keyFrames: updated });
                                  }}
                                  style={{ cursor: 'pointer' }}
                                />
                                {allEnabled ? '取消全部' : '全选'}
                              </label>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10 }}>
                              {frames.map((kf, idx) => (
                                <div key={idx} style={{
                                  border: kf.enabled !== false ? '2px solid #76B900' : '1px solid #333',
                                  borderRadius: 8,
                                  overflow: 'hidden',
                                  background: '#111',
                                  opacity: kf.enabled !== false ? 1 : 0.4,
                                  transition: 'all 0.15s',
                                }}>
                                  <img
                                    src={imgUrl(kf.file)}
                                    alt={`frame ${idx}`}
                                    style={{ width: '100%', height: 90, objectFit: 'cover', display: 'block' }}
                                  />
                                  <div style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <span style={{ fontSize: 10, color: '#888' }}>{(kf.time || 0).toFixed(1)}s</span>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: '#aaa', cursor: 'pointer' }}>
                                      <input
                                        type="checkbox"
                                        checked={kf.enabled !== false}
                                        onChange={e => {
                                          const updated = [...frames];
                                          updated[idx] = {...updated[idx], enabled: e.target.checked};
                                          updateSegment(i, { keyFrames: updated });
                                        }}
                                        style={{ cursor: 'pointer' }}
                                      />
                                      使用
                                    </label>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })()}

                      {project.mode !== 'template' && (
                        <div style={{ border: '1px solid #333', borderRadius: 10, padding: 14, background: '#0d0d0d' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                            <label style={{ fontSize: 13, color: '#76B900', fontWeight: 700 }}>AI视频画面提示词 <span style={{ color: '#555', fontWeight: 400 }}>（决定这个片段的视觉效果）</span></label>
                            <span style={{ fontSize: 11, color: '#555', background: '#1a1a1a', padding: '2px 8px', borderRadius: 4 }}>{seg.prompt?.effect || 'content-card'}</span>
                          </div>
                          <textarea
                            value={seg.promptText || ''}
                            onChange={e => updateSegment(i, { promptText: e.target.value })}
                            placeholder="描述这个片段的视频画面效果，例如：暗绿科技风格，故障标题3D翻转入场，RGB色差干扰..."
                            style={{ ...styles.textarea, minHeight: 80, borderColor: '#333' }}
                          />
                          <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                            <div style={{ flex: 1 }}>
                              <label style={{ ...styles.labelSmall, color: '#666' }}>特效类型</label>
                              <select
                                value={seg.prompt?.effect || 'content-card'}
                                onChange={e => updateSegment(i, { prompt: { ...seg.prompt, effect: e.target.value } })}
                                style={styles.select}
                              >
                                <option value="content-card">内容卡片</option>
                                <option value="glitch-title">故障标题</option>
                                <option value="code-block">代码块</option>
                                <option value="highlight">高亮强调</option>
                                <option value="image-show">图片展示</option>
                              </select>
                            </div>
                            <div style={{ flex: 2 }}>
                              <label style={{ ...styles.labelSmall, color: '#666' }}>特效描述</label>
                              <input
                                value={seg.prompt?.description || ''}
                                onChange={e => updateSegment(i, { prompt: { ...seg.prompt, description: e.target.value } })}
                                style={styles.input}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Title field (both modes) */}
                      <div>
                        <label style={styles.labelSmall}>标题 <span style={{ color: '#555' }}>（视觉大标题 / 故障标题文字）</span></label>
                        <input
                          value={seg.title || ''}
                          onChange={e => updateSegment(i, { title: e.target.value })}
                          placeholder="输入标题..."
                          style={styles.input}
                        />
                      </div>

                      {/* Lines field (both modes) */}
                      <div>
                        <label style={styles.labelSmall}>要点 <span style={{ color: '#555' }}>（换行分隔，用于内容卡片 / 代码块）</span></label>
                        <textarea
                          value={Array.isArray(seg.lines) ? seg.lines.join('\n') : (seg.lines || '')}
                          onChange={e => updateSegment(i, { lines: e.target.value.split('\n').map(l => l.trim()).filter(Boolean) })}
                          placeholder="输入要点，每行一个..."
                          style={{ ...styles.textarea, minHeight: 70 }}
                        />
                      </div>

                      {/* Subtitle & Voice Text */}
                      <div>
                        <label style={styles.labelSmall}>字幕与配音文字 <span style={{ color: '#555' }}>（显示在视频底部，同时作为AI配音朗读内容）</span></label>
                        <textarea
                          value={seg.subtitle || ''}
                          onChange={e => updateSegment(i, { subtitle: e.target.value, voiceText: e.target.value })}
                          placeholder="输入字幕和配音内容..."
                          style={{ ...styles.textarea, minHeight: 70 }}
                        />
                      </div>

                      {/* Template mode: duration + effect */}
                      {project.mode === 'template' && (
                        <>
                          <div style={{ display: 'flex', gap: 12 }}>
                            <div style={{ flex: 1 }}>
                              <label style={styles.labelSmall}>时长（秒）</label>
                              <input
                                type="number"
                                step="0.1"
                                min="0.5"
                                max="120"
                                value={seg.duration || 5}
                                onChange={e => updateSegment(i, { duration: parseFloat(e.target.value) || 5 })}
                                style={styles.input}
                              />
                            </div>
                            <div style={{ flex: 1 }}>
                              <label style={styles.labelSmall}>效果</label>
                              <select
                                value={seg.effect || seg.prompt?.effect || 'content-card'}
                                onChange={e => updateSegment(i, { effect: e.target.value })}
                                style={styles.select}
                              >
                                <option value="content-card">内容卡片</option>
                                <option value="glitch-title">故障标题</option>
                                <option value="code-block">代码块</option>
                                <option value="highlight">高亮强调</option>
                              </select>
                            </div>
                          </div>
                        </>
                      )}

                      <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
                        <button
                          onClick={async (e) => {
                            e.stopPropagation()
                            setGeneratingVoiceSeg(seg.id)
                            try {
                              await saveProject()
                              await api.generateVoice(projectId, seg.id)
                              await loadProject()
                            } catch (err) { setError(err.message) }
                            finally { setGeneratingVoiceSeg(null) }
                          }}
                          disabled={rendering || generatingVoiceSeg === seg.id}
                          style={{ ...styles.btn, ...styles.btnSmall, ...styles.btnSecondary }}
                        >
                          {generatingVoiceSeg === seg.id ? '生成中...' : '生成配音'}
                        </button>
                        {seg.voiceFile && (
                          <audio src={seg.voiceFile} controls style={{ height: 32, flex: 1 }} />
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function AnalyzingProgress({ progress }) {
  const pct = progress?.percent ?? 0
  return (
    <div style={{ textAlign: 'center', maxWidth: 500, width: '90vw' }}>
      <div style={{ fontSize: 20, color: '#76B900', marginBottom: 20 }}>正在分析视频中...</div>
      <div style={{ width: '100%', height: 10, background: '#222', borderRadius: 5, overflow: 'hidden', marginBottom: 16 }}>
        <div style={{ width: `${Math.min(pct, 100)}%`, height: '100%', background: '#76B900', borderRadius: 5, transition: 'width 0.5s' }} />
      </div>
      <p style={{ color: '#888', fontSize: 14 }}>{progress?.message || '正在处理...'}</p>
      {progress?.stage === 'error' && (
        <p style={{ color: '#f55', marginTop: 12 }}>分析出错，请刷新页面重试</p>
      )}
    </div>
  )
}

function statusText(s) {
  const map = {
    idle: '待渲染',
    voice_generating: '配音生成中',
    voice_done: '配音完成',
    preview_rendering: '预览渲染中',
    preview_done: '预览就绪',
    rendering: '最终渲染中',
    done: '完成',
  }
  return map[s] || s
}

const styles = {
  center: { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0a0a0a' },
  btn: { padding: '8px 18px', borderRadius: 8, border: 'none', fontSize: 14, fontWeight: 600, cursor: 'pointer', transition: 'all 0.15s' },
  btnPrimary: { background: '#76B900', color: '#000' },
  btnSecondary: { background: '#222', color: '#ccc', border: '1px solid #333' },
  btnAccent: { background: '#e63946', color: '#fff' },
  btnSmall: { padding: '6px 12px', fontSize: 12 },
  label: { display: 'block', fontSize: 13, color: '#888', marginBottom: 6 },
  labelSmall: { display: 'block', fontSize: 12, color: '#bbb', marginBottom: 4, fontWeight: 600 },
  input: { width: '100%', padding: '8px 12px', background: '#1a1a1a', border: '1px solid #333', borderRadius: 8, color: '#eee', fontSize: 14, outline: 'none' },
  select: { width: '100%', padding: '8px 12px', background: '#1a1a1a', border: '1px solid #333', borderRadius: 8, color: '#eee', fontSize: 14, outline: 'none' },
  textarea: { width: '100%', padding: '8px 12px', background: '#1a1a1a', border: '1px solid #333', borderRadius: 8, color: '#eee', fontSize: 14, outline: 'none', resize: 'vertical', lineHeight: 1.5 },
  orientationBtn: { flex: 1, padding: '8px 12px', background: '#1a1a1a', border: '1px solid #333', borderRadius: 8, color: '#888', fontSize: 13, cursor: 'pointer' },
  orientationActive: { borderColor: '#76B900', color: '#76B900', background: '#76B90010' },
}
