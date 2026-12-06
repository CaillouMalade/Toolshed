// The hooks that scripts drive the app through (window.__musicEncoderTest, the browser preview):
// on in development builds, and in a production build made with VITE_TEST_HOOKS=1, which the
// performance scripts use to measure the real, minified code. Release builds never set it, so
// the hooks and the preview are left out of them.
export const TEST_HOOKS: boolean = import.meta.env.DEV || import.meta.env.VITE_TEST_HOOKS === "1";
