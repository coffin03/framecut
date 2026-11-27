/**
 * 用户上传的封面图片处理：读成 JPEG dataURL。
 * 导出封面要走 IPC 传给主进程写文件，所以统一压到最长边 1920 以内，
 * 并给透明区域垫黑底，转 JPEG 时不会留下透明噪点。
 */

/** 把本地图片文件转成 JPEG dataURL 封面（最长边 1920，质量 0.85） */
export function imageFileToJpegCover(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(2, Math.round((img.naturalWidth * scale) / 2) * 2);
        const h = Math.max(2, Math.round((img.naturalHeight * scale) / 2) * 2);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('画布创建失败');
        // 透明区域垫黑底，转 JPEG 时不会留下透明噪点
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (error) {
        reject(error instanceof Error ? error : new Error('图片处理失败'));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片解码失败'));
    };
    img.src = url;
  });
}
