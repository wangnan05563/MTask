/**
 * T09080：从项目列表解析当前项目绑定的工作空间路径。
 * 找不到项目/未绑定/空白路径时返回空串，调用方据此省略 defaultPath（回退操作系统默认目录）。
 */
export interface ProjectWorkspaceRef {
  id: string;
  workspace_path?: string | null;
}

export function projectWorkspacePath(
  projectId: string | null | undefined,
  projects?: readonly ProjectWorkspaceRef[] | null,
): string {
  if (!projectId || !projects || projects.length === 0) return '';
  const hit = projects.find((p) => p.id === projectId);
  const raw = typeof hit?.workspace_path === 'string' ? hit.workspace_path.trim() : '';
  return raw;
}