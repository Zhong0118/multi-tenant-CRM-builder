const NATIONAL = /^(?:\+86)?(1[3-9]\d{9})$/;

export function maskPhone(phone: string): string {
  const match = phone.trim().replace(/[\s-]/g, "").match(NATIONAL);
  if (!match) return phone;
  const national = match[1];
  return `${national.slice(0, 3)}****${national.slice(7)}`;
}

/** 「188 0000 2000」 for a mainland number, anything else as stored. */
export function groupPhone(phone: string): string {
  const national = phone.trim().match(NATIONAL)?.[1];
  return national ? national.replace(/^(\d{3})(\d{4})/, "$1 $2 ") : phone;
}
