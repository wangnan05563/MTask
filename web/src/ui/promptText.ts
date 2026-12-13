/** 提示词卡片摘要：从 Markdown 正文提取一段纯文本，避免在网格里跑完整解析。 */
export function promptExcerpt(content: string, max = 160): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    // 链接/图片只保留可读文字，避免摘要里出现 URL 或 ![alt]
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, ' $1 ')
    // 只去掉行首 Markdown 标记；词内连字符/下划线原样保留
    .replace(/^#{1,6}\s+/gm, ' ')
    .replace(/^\s*>\s?/gm, ' ')
    .replace(/^\s*[-*+]\s+/gm, ' ')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
