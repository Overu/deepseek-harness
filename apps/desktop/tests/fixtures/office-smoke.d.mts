/** Measure a packaged Office operation without changing its deadline or outcome. */
export function officeProbe(
  extension: string, traceOffice: boolean,
): <T>(operation: string, invoke: () => Promise<T>) => Promise<T>
