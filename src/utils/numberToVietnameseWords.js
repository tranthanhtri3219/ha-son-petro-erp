/**
 * Tiện ích đọc số tiền thành chữ tiếng Việt chuẩn cho chứng từ kế toán
 * Tuân thủ Thông tư 99/2025/TT-BTC & Luật Kế toán:
 * - Xử lý chính xác các hàng: tỷ, triệu, nghìn, trăm, chục, đơn vị.
 * - Quy tắc ngữ âm tiếng Việt: "linh", "mươi mốt", "mươi lăm", "tư", "năm", "lăm".
 * - Tự động viết hoa chữ cái đầu tiên và kết thúc bằng "đồng chẵn."
 */

const DIGIT_WORDS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const SCALE_WORDS = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ', 'tỷ tỷ'];

function readThreeDigits(threeDigits, showZeroHundred = false) {
  const hundreds = Math.floor(threeDigits / 100);
  const tens = Math.floor((threeDigits % 100) / 10);
  const units = threeDigits % 10;
  let result = '';

  // 1. Đọc hàng trăm
  if (hundreds > 0 || showZeroHundred) {
    result += `${DIGIT_WORDS[hundreds]} trăm `;
  }

  // 2. Đọc hàng chục
  if (tens > 1) {
    result += `${DIGIT_WORDS[tens]} mươi `;
    // Đọc hàng đơn vị khi hàng chục > 1
    if (units === 1) {
      result += 'mốt ';
    } else if (units === 4) {
      result += 'tư ';
    } else if (units === 5) {
      result += 'lăm ';
    } else if (units > 0) {
      result += `${DIGIT_WORDS[units]} `;
    }
  } else if (tens === 1) {
    result += 'mười ';
    // Đọc hàng đơn vị khi hàng chục = 1
    if (units === 5) {
      result += 'lăm ';
    } else if (units > 0) {
      result += `${DIGIT_WORDS[units]} `;
    }
  } else if (tens === 0 && units > 0) {
    if (hundreds > 0 || showZeroHundred) {
      result += 'linh ';
    }
    result += `${DIGIT_WORDS[units]} `;
  }

  return result.trim();
}

/**
 * Đọc số tiền nguyên sang chữ tiếng Việt
 * @param {number|string} amount Số tiền cần chuyển đổi
 * @param {string} suffix Phần đuôi tiền tệ (mặc định: 'đồng chẵn.')
 * @returns {string} Chuỗi đọc bằng chữ
 */
export function numberToVietnameseWords(amount, suffix = 'đồng chẵn.') {
  const rawNum = Number(amount);
  if (isNaN(rawNum) || rawNum === 0) {
    return `Không ${suffix}`;
  }

  const isNegative = rawNum < 0;
  let remaining = Math.round(Math.abs(rawNum));

  // Tách từng nhóm 3 chữ số (từ phải sang trái)
  const groups = [];
  while (remaining > 0) {
    groups.push(remaining % 1000);
    remaining = Math.floor(remaining / 1000);
  }

  let words = '';
  for (let i = groups.length - 1; i >= 0; i--) {
    const groupValue = groups[i];
    if (groupValue > 0) {
      // Chỉ đọc "không trăm" nếu không phải nhóm cao nhất
      const showZeroHundred = i < groups.length - 1;
      const groupText = readThreeDigits(groupValue, showZeroHundred);
      const scaleText = SCALE_WORDS[i] || '';
      words += `${groupText} ${scaleText} `;
    }
  }

  let cleaned = words.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return `Không ${suffix}`;
  }

  // Viết hoa chữ cái đầu tiên
  cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);

  if (isNegative) {
    cleaned = `Âm ${cleaned.charAt(0).toLowerCase() + cleaned.slice(1)}`;
  }

  return suffix ? `${cleaned} ${suffix}`.trim() : cleaned;
}

export default numberToVietnameseWords;
