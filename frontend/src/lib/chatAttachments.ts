/** Shared attachment reader for Workspace AI Assistant and Standalone Chat. */
import type { ChatSendAttachment } from '../types';

export const MAX_CHAT_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function readChatAttachmentFiles(
  fileList: FileList | File[] | null,
  existingCount: number,
): Promise<{ added: ChatSendAttachment[]; error: string | null }> {
  if (!fileList || fileList.length === 0) return { added: [], error: null };
  const files = Array.from(fileList);
  const remaining = MAX_CHAT_ATTACHMENTS - existingCount;
  if (remaining <= 0) {
    return { added: [], error: `单条消息最多附带 ${MAX_CHAT_ATTACHMENTS} 个附件` };
  }

  const added: ChatSendAttachment[] = [];
  let error: string | null = null;

  for (const file of files.slice(0, remaining)) {
    const isImage = file.type.startsWith('image/');
    if (isImage) {
      if (file.size > MAX_IMAGE_BYTES) {
        error = `图片 ${file.name} 超过 2 MB，请压缩后再上传`;
        continue;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      added.push({
        filename: file.name || `screenshot-${Date.now()}.png`,
        mime_type: file.type || 'image/png',
        size: file.size,
        data_base64: base64,
      });
    } else {
      if (file.size > MAX_TEXT_BYTES) {
        error = `文本/代码文件 ${file.name} 超过 200 KB，请截取关键片段上传`;
        continue;
      }
      const text = await file.text();
      if (text.includes('\0')) {
        error = `${file.name} 为二进制文件，仅支持图片或文本/代码类文件`;
        continue;
      }
      added.push({
        filename: file.name,
        mime_type: file.type || 'text/plain',
        size: file.size,
        text: text.slice(0, 20000),
      });
    }
  }

  return { added, error };
}
