// Vite, and so Vitest, imports a file's text with `?raw`. A test uses it to check componentModel.ts
// for Unicode property escapes, which Node runs but the app's engine may not.
declare module '*?raw' {
  const text: string;
  export default text;
}
