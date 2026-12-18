/**
 * 桌面壳预加载脚本（Electron）。
 *
 * 存在的唯一理由：主进程的原生能力（如系统目录选择对话框）无法被渲染进程直接调用，
 * 而开启 nodeIntegration 会把整个 Node 运行时暴露给页面，风险过大。
 * 这里用 contextBridge 只暴露一个最小白名单 API（mtaskDesktop.openDirectory），
 * 渲染进程（web/src/ui/desktop.ts）按是否存在该对象决定走原生对话框还是降级方案。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mtaskDesktop', {
  /** 唤起系统「选择文件夹」对话框；取消返回 null */
  openDirectory: () => ipcRenderer.invoke('dialog:open-directory'),
  /** T09080：唤起系统「选择文件」对话框（可带 defaultPath/accept/multiple）；返回文件字节供渲染进程组装 File */
  openFiles: (options) => ipcRenderer.invoke('dialog:open-files', options),
  /** T03240（AI-101 ④）：在系统文件管理器中定位产物文件（不存在时主进程静默处理） */
  revealPath: (p) => ipcRenderer.invoke('dialog:reveal-path', p),
  /** 应用内一键下载更新安装包（T00878）：主进程下载到系统下载目录，返回结果对象（T02071 起含取消/续传态） */
  downloadUpdate: (url) => ipcRenderer.invoke('update:download', url),
  /** T02071：下载中途取消——主进程断连但保留 .part，再次 downloadUpdate 走 Range 续传 */
  cancelUpdateDownload: () => ipcRenderer.invoke('update:cancel'),
  /** T02976 补：查询是否有下载正在进行（设置页切走再回来、或菜单发起下载时恢复进度与取消入口） */
  getActiveUpdate: () => ipcRenderer.invoke('update:active'),
  /** 对已下载的安装包执行静默安装（T00878）；T02071 起回收退出码并返回安装回执，失败不再盲退出 */
  installUpdate: (filePath, targetVersion) => ipcRenderer.invoke('update:install', filePath, targetVersion),
  /** T02071：取回上一次静默安装的回执（installed/failed，一次消费即清；无待回执时为 null） */
  getUpdatePendingResult: () => ipcRenderer.invoke('update:pending-result'),
  /** 订阅下载进度；返回取消订阅函数，避免重复监听 */
  onUpdateProgress: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  },
  /** T02976：菜单通道下载失败后的「重试」——重走整条在线更新流程（检查→确认→下载） */
  retryOnlineUpdate: () => ipcRenderer.invoke('update:retry'),
  /** T01057-FR1.1：任务通知开关（持久化在主进程 userData/notify-prefs.json） */
  getNotifyEnabled: () => ipcRenderer.invoke('notify:get-enabled'),
  setNotifyEnabled: (enabled) => ipcRenderer.invoke('notify:set-enabled', enabled),
  /** T08598：开机自动启动开关（当前用户登录项；返回实际生效状态） */
  getAutoStart: () => ipcRenderer.invoke('app:get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.invoke('app:set-auto-start', enabled),
  /** T05767：弹出独立置顶的执行会话监控窗口（主应用最小化后仍可见） */
  openExecMonitor: () => ipcRenderer.invoke('exec-monitor:open'),
  /** T03776：关闭交互偏好 { closeAction: 'minimize_to_tray'|'exit_app', rememberChoice: boolean } */
  getClosePrefs: () => ipcRenderer.invoke('close:get-prefs'),
  setClosePrefs: (patch) => ipcRenderer.invoke('close:set-prefs', patch),
  /** 订阅「通知点击 → 定位任务」事件（载荷为 task_no）；返回取消订阅函数 */
  onNavigateTask: (cb) => {
    const listener = (_e, taskNo) => cb(taskNo);
    ipcRenderer.on('notify:navigate', listener);
    return () => ipcRenderer.removeListener('notify:navigate', listener);
  },
});
