/**
 * Exponential moving average of burst time, the same idea as the textbook's
 * exponential averaging for predicting the next CPU burst:
 *   next = alpha * measured + (1 - alpha) * previous
 */
export function ema(previous: number, measured: number, alpha: number): number {
  if (!(alpha > 0 && alpha <= 1)) throw new RangeError(`alpha must be in (0, 1], got ${alpha}`);
  return alpha * measured + (1 - alpha) * previous;
}
