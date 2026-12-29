/** The code that a prompt which was not sent leaves for the end of a run without a UI. Here that would be the test's own. */
export function takeExitCode() {
  const { exitCode } = process;
  process.exitCode = undefined;
  return exitCode;
}
