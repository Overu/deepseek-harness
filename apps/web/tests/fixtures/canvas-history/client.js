/** Minimal client dependency for keyless Canvas and skill-center replay. */
window.__ModuleLoader__.load({
  id: '@fixture/canvas-history',
  factory: () => ({}),
  provides: {
    '@insight-ai/desktop-integration/client': () => ({ usePageView() {} }),
  },
})
