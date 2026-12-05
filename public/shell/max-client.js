async function streamAgentChatResponse(endpoint, payload, onDelta) {
  if (!userState.token) {
    throw new Error('请先登录后再使用问问 Max');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(userState.token ? { Authorization: `Bearer ${userState.token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({}));
    throw new Error(
      errorPayload.detail
        ? `${errorPayload.message}：${errorPayload.detail}`
        : errorPayload.message || 'AI 请求失败',
    );
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const events = buffer.split('\n\n');
    buffer = events.pop() || '';

    for (const eventText of events) {
      const dataLine = eventText.split('\n').find((line) => line.startsWith('data:'));

      if (!dataLine) {
        continue;
      }

      const eventPayload = JSON.parse(dataLine.replace(/^data:\s*/, ''));

      if (eventPayload.error) {
        throw new Error(eventPayload.error.message || 'AI 服务返回错误');
      }

      if (eventPayload.delta) {
        onDelta(eventPayload.delta);
      }
    }

    if (done) {
      break;
    }
  }
}

async function streamAiChatResponse(payload, onDelta) {
  return streamAgentChatResponse('/ai/chat', payload, onDelta);
}

async function streamKnowledgeRagResponse(payload, onDelta) {
  return streamAgentChatResponse('/ai/knowledge/chat', payload, onDelta);
}

function streamCircuitChatResponse(payload, { signal, onProgress } = {}) {
  if (!window.CircuitChat) throw new Error('流式回答组件未加载，请刷新后重试。');
  return window.CircuitChat.request({
    url: `${API_BASE_URL}/ai/circuit/chat`,
    token: userState.token,
    payload,
    signal,
    onProgress,
  });
}

async function startAiBackgroundTask(kind, scopeId, payload) {
  return (
    await callApi('/ai/tasks', {
      method: 'POST',
      body: JSON.stringify({ kind, scopeId: scopeId || '', payload }),
    })
  ).task;
}

async function getAiBackgroundTask(id, { watching = true } = {}) {
  return (
    await callApi(`/ai/tasks/${encodeURIComponent(id)}?watching=${watching ? '1' : '0'}`, {
      method: 'GET',
    })
  ).task;
}

async function getLatestAiBackgroundTask(kind, scopeId = '') {
  const query = new URLSearchParams({ kind, scopeId });
  return (await callApi(`/ai/tasks/latest?${query}`, { method: 'GET' })).task;
}

async function setAiBackgroundTaskPresence(id, watching) {
  if (!id || !userState.token) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/presence`, {
    method: 'POST',
    body: JSON.stringify({ watching }),
  });
}

function leaveAiBackgroundTask(id) {
  if (!id || !userState.token) return;
  fetch(`${API_BASE_URL}/ai/tasks/${encodeURIComponent(id)}/presence`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userState.token}`,
    },
    body: JSON.stringify({ watching: false }),
    keepalive: true,
  }).catch(() => {});
}

async function acknowledgeAiBackgroundTask(id) {
  if (!id) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/acknowledge`, {
    method: 'POST',
    body: '{}',
  });
}

async function resumeAiBackgroundTask(id, payload) {
  return (
    await callApi(`/ai/tasks/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      body: JSON.stringify({ payload }),
    })
  ).task;
}

async function cancelAiBackgroundTask(id) {
  if (!id) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: '{}',
  });
}
