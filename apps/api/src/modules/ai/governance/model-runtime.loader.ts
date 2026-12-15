export function runtime(): typeof import('./model-runtime') {
  // CommonJS Nest also serves deployments without loading the optional SDK.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy CommonJS SDK boundary
  return require('./model-runtime') as typeof import('./model-runtime');
}
