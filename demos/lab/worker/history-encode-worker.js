import { encodeState } from './history.js';

globalThis.onmessage = async ({ data: { id, value } }) => {
  try {
    const bytes = await encodeState(value);
    postMessage({ id, bytes }, [bytes.buffer]);
  } catch (error) {
    postMessage({ id, error: error.message || String(error) });
  }
};
