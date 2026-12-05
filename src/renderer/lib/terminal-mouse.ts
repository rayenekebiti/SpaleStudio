export function isRightButtonReport(data: string): boolean {
  const report = /^\x1b\[<(\d+);\d+;\d+[Mm]$/.exec(data);
  if (!report) return false;
  const button = Number(report[1]);
  return (button & 3) === 2 && (button & (64 | 128)) === 0;
}
