export const clientConfig = {
  apiBase: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  wsPath: import.meta.env.VITE_WS_PATH || '/socket.io',
};
if (!/^\/[a-zA-Z0-9/_.-]+$/.test(clientConfig.wsPath)) throw new Error('Invalid VITE_WS_PATH');
if (!clientConfig.apiBase.startsWith('/') && !/^https?:\/\//.test(clientConfig.apiBase))
  throw new Error('Invalid VITE_API_BASE_URL');
