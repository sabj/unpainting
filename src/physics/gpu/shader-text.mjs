/** A shader beside a module: Node reads it from disk, a browser fetches it. */
export async function shaderText(url) {
  if (globalThis.process?.versions?.node) return (await import('node:fs')).readFileSync(url, 'utf8');
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return answer.text();
}
