export function chanceTenths(stake, target) {
  return stake > 0 && target > stake ? Math.min(750, Math.round(stake * 1000 / target)) : 0;
}
