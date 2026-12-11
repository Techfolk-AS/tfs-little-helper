import { isLastWorkingDay } from '../src/dates.js';
import { localDate } from '../src/model.js';

const date = process.argv[2] ?? localDate(new Date(), 'Europe/Oslo');
console.log(`should_send=${isLastWorkingDay(date)}`);
