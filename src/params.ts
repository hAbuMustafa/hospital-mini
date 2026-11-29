import { defineParams } from '@sveltejs/kit/params';

function matchFileNumber(value: string) {
  return (/^\d{1,5}$/).test(value);
}

function matchNumber(value: string) {
  return !isNaN(value);
}

function matchYy(value: string) {
  const thisYear = new Date().getFullYear() - 2000;

  return (/^\d{2}$/).test(value) && Number(value) >= 24 && Number(value) <= thisYear;
}

export const params = defineParams({
	fileNumber: (param) => (matchFileNumber(param) ? param : undefined),
	number: (param) => (matchNumber(param) ? param : undefined),
	yy: (param) => (matchYy(param) ? param : undefined)
});
