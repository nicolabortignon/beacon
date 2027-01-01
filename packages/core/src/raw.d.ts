// Vite, and so Vitest, imports a file's text with `?raw`. The tests use it to read the repository's
// CHANGELOG.md; the web app gets the same declaration from vite/client.
declare module '*?raw' {
  const text: string;
  export default text;
}
