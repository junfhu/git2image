import React, { useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'

export default function UploadPage() {
  const navigate = useNavigate()
  const [dragActive, setDragActive] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadPercent, setUploadPercent] = useState(0)
  const [statusMsg, setStatusMsg] = useState('')
  const [error, setError] = useState('')
  const [mode, setMode] = useState('auto')

  const handleUpload = async (file) => {
    if (!file || !file.type.startsWith('video/')) {
      setError('请上传视频文件')
      return
    }
    setUploading(true)
    setError('')
    setUploadPercent(0)
    setStatusMsg('正在上传...')

    try {
      // Use XMLHttpRequest for progress tracking
      const formData = new FormData()
      formData.append('video', file)
      formData.append('mode', mode)

      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/upload')

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const pct = Math.round((e.loaded / e.total) * 100)
          setUploadPercent(pct)
          setStatusMsg(`正在上传... ${pct}%`)
        }
      }

      xhr.onload = () => {
        if (xhr.status === 200) {
          const res = JSON.parse(xhr.responseText)
          if (res.success) {
            if (mode === 'template') {
              setStatusMsg('模板项目创建完成！')
              navigate(`/editor/${res.projectId}`)
            } else {
              setStatusMsg('上传成功！正在分析视频中...')
              // Navigate to editor which will poll progress
              navigate(`/editor/${res.projectId}?analyzing=1`)
            }
          } else {
            setError(res.error || '上传失败')
            setUploading(false)
          }
        } else {
          setError('上传失败')
          setUploading(false)
        }
      }

      xhr.onerror = () => {
        setError('上传出错')
        setUploading(false)
      }

      xhr.send(formData)
    } catch (err) {
      setError(err.message)
      setUploading(false)
    }
  }

  const onDrag = (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'dragenter' || e.type === 'dragover') setDragActive(true)
    else if (e.type === 'dragleave') setDragActive(false)
  }

  const onDrop = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setDragActive(false)
    if (e.dataTransfer.files?.[0]) handleUpload(e.dataTransfer.files[0])
  }

  const onFileChange = (e) => {
    if (e.target.files?.[0]) handleUpload(e.target.files[0])
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0a0a0a', padding: 40 }}>
      <h1 style={{ fontSize: 42, fontWeight: 800, marginBottom: 12, color: '#76B900', letterSpacing: 2 }}>AI视频编辑器</h1>
      <p style={{ fontSize: 16, color: '#888', marginBottom: 24 }}>上传视频 → 自动分析 → 编辑效果 → 生成新视频</p>

      {/* Mode selector */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 24 }}>
        <button
          onClick={() => setMode('auto')}
          disabled={uploading}
          style={{
            padding: '10px 20px',
            borderRadius: 10,
            border: mode === 'auto' ? '2px solid #76B900' : '1px solid #333',
            background: mode === 'auto' ? '#76B90015' : '#1a1a1a',
            color: mode === 'auto' ? '#76B900' : '#888',
            fontSize: 14,
            fontWeight: 600,
            cursor: uploading ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s',
          }}
        >
          自动分析模式
        </button>
        <button
          onClick={() => setMode('template')}
          disabled={uploading}
          style={{
            padding: '10px 20px',
            borderRadius: 10,
            border: mode === 'template' ? '2px solid #76B900' : '1px solid #333',
            background: mode === 'template' ? '#76B90015' : '#1a1a1a',
            color: mode === 'template' ? '#76B900' : '#888',
            fontSize: 14,
            fontWeight: 600,
            cursor: uploading ? 'not-allowed' : 'pointer',
            transition: 'all 0.15s',
          }}
        >
          模板模式
        </button>
      </div>

      <div
        onDragEnter={onDrag} onDragLeave={onDrag} onDragOver={onDrag} onDrop={onDrop}
        style={{
          width: 600, maxWidth: '90vw',
          height: 320,
          border: `2px dashed ${dragActive ? '#76B900' : '#333'}`,
          borderRadius: 20,
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          background: dragActive ? '#76B90010' : '#111',
          transition: 'all 0.2s',
          cursor: uploading ? 'default' : 'pointer',
          position: 'relative',
        }}
      >
        {uploading ? (
          <div style={{ width: '80%', textAlign: 'center' }}>
            {/* Progress bar */}
            <div style={{ width: '100%', height: 8, background: '#222', borderRadius: 4, overflow: 'hidden', marginBottom: 16 }}>
              <div style={{
                width: `${uploadPercent}%`,
                height: '100%',
                background: '#76B900',
                transition: 'width 0.2s',
                borderRadius: 4,
              }} />
            </div>
            <p style={{ color: '#76B900', fontSize: 18 }}>{statusMsg}</p>
          </div>
        ) : (
          <>
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#76B900" strokeWidth="1.5" style={{ marginBottom: 20 }}>
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p style={{ fontSize: 18, color: '#ccc', marginBottom: 12 }}>拖拽视频文件到此处</p>
            <p style={{ fontSize: 14, color: '#666' }}>或点击选择文件</p>
            <input type="file" accept="video/*" onChange={onFileChange} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} />
          </>
        )}
      </div>

      {error && (
        <div style={{ marginTop: 20, padding: '12px 20px', background: '#300', borderRadius: 8, color: '#f88' }}>{error}</div>
      )}

      {/* Recent projects */}
      <RecentProjects />
    </div>
  )
}

function RecentProjects() {
  const [projects, setProjects] = React.useState([])
  const navigate = useNavigate()

  React.useEffect(() => {
    api.listProjects().then(setProjects).catch(() => {})
  }, [])

  if (projects.length === 0) return null

  return (
    <div style={{ marginTop: 40, width: 600, maxWidth: '90vw' }}>
      <h3 style={{ color: '#888', fontSize: 14, marginBottom: 12 }}>最近项目</h3>
      {projects.map(p => (
        <div
          key={p.id}
          onClick={() => navigate(`/editor/${p.id}`)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '12px 16px', background: '#151515', borderRadius: 8,
            marginBottom: 8, cursor: 'pointer', border: '1px solid #222',
          }}
        >
          <div>
            <div style={{ color: '#ccc', fontSize: 14 }}>{p.title}</div>
            <div style={{ color: '#555', fontSize: 12, marginTop: 4 }}>{p.duration?.toFixed(1)}s · {p.orientation === 'portrait' ? '竖屏' : '横屏'}</div>
          </div>
          <div style={{ color: '#76B900', fontSize: 12 }}>{statusLabel(p.status)}</div>
        </div>
      ))}
    </div>
  )
}

function statusLabel(s) {
  const map = { idle: '待处理', voice_done: '配音完成', preview_done: '预览就绪', done: '完成', rendering: '渲染中' }
  return map[s] || s
}
