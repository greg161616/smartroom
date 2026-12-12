export const PROFILE_GENDERS = [
  {value: 'female', label: 'Female'},
  {value: 'male', label: 'Male'},
] as const;

export type ProfileGender = (typeof PROFILE_GENDERS)[number]['value'];

export type ProfileDetails = {
  display_name: string | null;
  birthday: string | null;
  gender: string | null;
};

export function isValidBirthday(value: string, today = new Date()): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;

  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day > daysInMonth) return false;
  if (year > today.getFullYear()) return false;
  if (year === today.getFullYear() && month > today.getMonth() + 1) return false;
  return year !== today.getFullYear() || month !== today.getMonth() + 1 || day <= today.getDate();
}

export function isCompleteProfile(profile: ProfileDetails | null): boolean {
  return Boolean(
    profile?.display_name?.trim()
    && profile.birthday
    && isValidBirthday(profile.birthday)
    && PROFILE_GENDERS.some(option => option.value === profile.gender),
  );
}
