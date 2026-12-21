/** Only known diagnostics cross the worker boundary. Runtime messages can contain input or paths. */
export function embeddingFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/Module did not self-register/i.test(message)) return "The native model runtime did not self-register.";
  if (/protobuf|truncat|incomplete|invalid.*model|parse.*model/i.test(message)) return "The model file is incomplete or invalid.";
  if (/ENOSPC|disk.*full/i.test(message)) return "The model cache has no free disk space.";
  if (/EACCES|EPERM|permission/i.test(message)) return "The model cache could not be accessed.";
  if (/fetch|download|network|offline|ECONN|ENOTFOUND|ETIMEDOUT/i.test(message)) return "The model download failed.";
  return "The model runtime could not complete the request.";
}
