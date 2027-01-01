/**
 * How long a test waits for the post editor to appear. The editor loads lazily, Lexical and all,
 * and each test file loads it afresh, which can take more than the default second while other test
 * files run.
 */
export const EDITOR_LOADS = {timeout: 5000};
