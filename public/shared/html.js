(function exposeHtml(root) {
  const entities = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => entities[character]);
  }
  const html = Object.freeze({ escapeHtml });
  if (typeof module !== 'undefined' && module.exports) module.exports = html;
  else root.FreeBbsHtml = html;
})(globalThis);
