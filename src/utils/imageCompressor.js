/**
 * imageCompressor.js - Nén ảnh hiện trường sắc nét cho Hà Sơn Petro (Supabase Pro Storage 100 GB)
 * Mục tiêu: maxWidth 1600px, quality 0.82, dung lượng <= 350KB/ảnh — đọc rõ số cơ trụ bơm & thước đo bồn
 */

export async function compressFieldImage(file, maxWidth = 1600, initialQuality = 0.82) {
  if (typeof window === 'undefined' || !window.document) {
    return file;
  }

  // Nếu file đã là chuỗi base64 hoặc string
  if (typeof file === 'string') {
    return file;
  }

  return new Promise((resolve) => {
    try {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);

      img.onload = async () => {
        URL.revokeObjectURL(objectUrl);
        try {
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;

          // Thu nhỏ nếu chiều rộng vượt quá maxWidth (1600px)
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(file);
            return;
          }

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, width, height);

          // Nén chuẩn JPEG quality 0.82
          const targetMime = 'image/jpeg';
          const exportBlob = (q) =>
            new Promise((res) => {
              canvas.toBlob((blob) => res(blob), targetMime, q);
            });

          let currentQuality = initialQuality;
          let compressedBlob = await exportBlob(currentQuality);

          // Mục tiêu <= 350KB (358400 bytes) trên Supabase Pro Private Storage
          const TARGET_MAX_BYTES = 358400;
          while (compressedBlob && compressedBlob.size > TARGET_MAX_BYTES && currentQuality > 0.5) {
            currentQuality -= 0.08;
            const nextBlob = await exportBlob(currentQuality);
            if (nextBlob && nextBlob.size < compressedBlob.size) {
              compressedBlob = nextBlob;
            } else {
              break;
            }
          }

          resolve(compressedBlob || file);
        } catch (canvasErr) {
          console.warn('[imageCompressor] Lỗi canvas:', canvasErr);
          resolve(file);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      };
    } catch (err) {
      console.warn('[imageCompressor] Lỗi nén ảnh:', err);
      resolve(file);
    }
  });
}

/**
 * Chuyển Blob/File sang chuỗi Base64
 */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
