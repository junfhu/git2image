async function fetchJSON(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000); // 60 second timeout
  options.signal = controller.signal;

  try {
    const res = await fetch(url, options);
    clearTimeout(timeout);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || res.statusText);
    }
    return res.json();
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
}

export const api = {
  uploadVideo: (file) => {
    const fd = new FormData();
    fd.append('video', file);
    return fetchJSON('/api/upload', { method: 'POST', body: fd });
  },
  getProject: (id) => fetchJSON(`/api/projects/${id}`),
  updateProject: (id, data) => fetchJSON(`/api/projects/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }),
  generateVoice: (id, segId) => fetchJSON(`/api/projects/${id}/voice/${segId}`, { method: 'POST' }),
  generateAllVoices: (id) => fetchJSON(`/api/projects/${id}/voice-all`, { method: 'POST' }),
  preview: (id) => fetchJSON(`/api/projects/${id}/preview`, { method: 'POST' }),
  render: (id) => fetchJSON(`/api/projects/${id}/render`, { method: 'POST' }),
  getStatus: (id) => fetchJSON(`/api/projects/${id}/status`),
  listProjects: () => fetchJSON('/api/projects'),
};
