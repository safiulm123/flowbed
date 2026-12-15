export default function config(phase) {
  if (phase === 'phase-production-server') {
    console.log(`FlowBed (nextjs) bugs: ${process.env.FLOWBED_BUGS || 'none'}  truth token: ${process.env.FLOWBED_TRUTH_TOKEN || 'flowbed-truth'}`);
  }
  return { outputFileTracingRoot: new URL('..', import.meta.url).pathname, devIndicators: false, poweredByHeader: false };
}
