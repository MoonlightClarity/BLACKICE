export const CRON_RETIRED_MESSAGE = 'Cronjobs have been retired. Use a Goal in a chat for ongoing work. Saved schedules and results remain available as read-only history.';
export const cronRetiredError = () => Object.assign(new Error(CRON_RETIRED_MESSAGE), {
  status: 410, code: 'CRONJOBS_RETIRED', actionDispatched: false,
});
