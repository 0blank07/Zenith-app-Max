/**
 * Custom Node.js ESM module loader hook for test execution.
 * Resolves Next.js subpath imports (like 'next/server') to physical files ('next/server.js')
 * and provides mock exports for CSS modules when executing tests under `node --test`.
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') {
    return nextResolve('next/server.js', context);
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.css') || url.includes('.module.css')) {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'const proxy = new Proxy({}, { get: (t, p) => String(p) }); export default proxy;'
    };
  }
  return nextLoad(url, context);
}
