import type { CompatibilityFactor } from '../roommates/roommate.types';
import type { AiMatchNarrative } from './match-explanation.types';

function describeMatchLevel(score: number): string {
  if (score >= 80) {
    return 'cao';
  }
  if (score >= 60) {
    return 'khá tốt';
  }
  if (score >= 40) {
    return 'trung bình';
  }
  return 'thấp';
}

/**
 * Sinh bản tóm tắt, điểm mạnh và điểm cần lưu ý deterministic từ bảng điểm hệ thống khi Gemini lỗi/timeout (UC-35).
 */
export function buildFallbackMatchNarrative(
  score: number,
  factors: CompatibilityFactor[],
): AiMatchNarrative {
  const highlights: string[] = [];
  const considerations: string[] = [];
  const strongLabels: string[] = [];
  const weakLabels: string[] = [];

  for (const factor of factors) {
    if (factor.score >= factor.maxScore) {
      highlights.push(`${factor.label}: đạt tối đa ${factor.score}/${factor.maxScore} điểm`);
      strongLabels.push(factor.label);
    } else if (factor.score > 0 && factor.score >= factor.maxScore * 0.6) {
      highlights.push(`${factor.label}: tương đồng tốt (${factor.score}/${factor.maxScore} điểm)`);
      strongLabels.push(factor.label);
    } else if (factor.score > 0) {
      considerations.push(
        `${factor.label}: đạt ${factor.score}/${factor.maxScore} điểm — nên trao đổi thêm để thống nhất thói quen`,
      );
      weakLabels.push(factor.label);
    } else {
      considerations.push(
        `${factor.label}: chưa trùng khớp (0/${factor.maxScore} điểm) — cần cân nhắc kỹ trước khi ở ghép`,
      );
      weakLabels.push(factor.label);
    }
  }

  const level = describeMatchLevel(score);
  const parts: string[] = [`Mức độ tương thích giữa hai hồ sơ ở mức ${level} (${score}/100).`];

  if (strongLabels.length > 0) {
    parts.push(`Điểm mạnh nổi bật: ${strongLabels.slice(0, 3).join(', ')}.`);
  }
  if (weakLabels.length > 0) {
    parts.push(`Điểm cần trao đổi thêm: ${weakLabels.slice(0, 3).join(', ')}.`);
  }

  return {
    summary: parts.join(' '),
    highlights,
    considerations,
  };
}
