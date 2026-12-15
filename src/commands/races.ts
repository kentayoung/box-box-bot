import { ApplicationCommandOptionType as Option, ChannelType } from '../types.js';

const monthOption = { type: Option.STRING, name: 'month', description: 'Month to research (default: this month)', choices: [{ name: 'This month', value: 'this' }, { name: 'Next month', value: 'next' }] };
const sourceOptions = [
  { type: Option.STRING, name: 'name', description: 'Series or calendar name', required: true, min_length: 1, max_length: 100 },
  { type: Option.STRING, name: 'url', description: 'Official calendar URL (public HTTPS); no credentials, ports or local hosts', required: true, min_length: 1, max_length: 500 },
];
export const racesCommand = {
  name: 'races',
  description: 'Verified monthly real-world races, prioritizing GT and endurance',
  default_member_permissions: '32',
  dm_permission: false,
  options: [
    { type: Option.SUB_COMMAND, name: 'channel', description: 'Set the monthly channel without posting immediately', options: [{ type: Option.CHANNEL, name: 'channel', description: 'Channel for monthly race digests', required: true, channel_types: [ChannelType.GUILD_TEXT, ChannelType.GUILD_ANNOUNCEMENT] }] },
    { type: Option.SUB_COMMAND, name: 'preview', description: 'Privately preview verified races without posting to the channel', options: [monthOption] },
    { type: Option.SUB_COMMAND, name: 'refresh', description: 'Fetch official calendars now and save JSON only; never post or edit a message', options: [monthOption] },
    { type: Option.SUB_COMMAND, name: 'post', description: 'Publish or update the selected month now', options: [monthOption] },
    { type: Option.SUB_COMMAND, name: 'status', description: 'Show the monthly channel and schedule status' },
    { type: Option.SUB_COMMAND, name: 'stop', description: 'Disable monthly scheduling, keeping history and channel settings' },
    { type: Option.SUB_COMMAND, name: 'add', description: 'Follow a series: register its official calendar for research (requires TAVILY_API_KEY and GEMINI_API_KEY)', options: sourceOptions },
    { type: Option.SUB_COMMAND, name: 'event-add', description: 'Manually add one event yourself with dates you confirm; no API keys needed', options: [
      { type: Option.STRING, name: 'name', description: 'Event name', required: true, min_length: 1, max_length: 100 },
      { type: Option.STRING, name: 'series', description: 'Series or organizer', required: true, min_length: 1, max_length: 100 },
      { type: Option.STRING, name: 'start', description: 'Confirmed start date (YYYY-MM-DD)', required: true, min_length: 10, max_length: 10 },
      { type: Option.STRING, name: 'url', description: 'Event source URL (public HTTPS)', required: true, min_length: 1, max_length: 500 },
      { type: Option.STRING, name: 'end', description: 'Confirmed end date (YYYY-MM-DD); defaults to start', min_length: 10, max_length: 10 },
      { type: Option.STRING, name: 'category', description: 'Category (default: GT)', choices: [{ name: 'GT & Endurance', value: 'GT' }, { name: 'Major Series & Specials', value: 'major' }] },
      { type: Option.STRING, name: 'watch-url', description: 'Watch information URL (public HTTPS)', min_length: 1, max_length: 500 },
    ] },
    { type: Option.SUB_COMMAND, name: 'remove', description: 'Remove a saved race by its /races list ID', options: [{ type: Option.STRING, name: 'id', description: 'Exact saved event ID from /races list', required: true, min_length: 36, max_length: 36 }] },
    { type: Option.SUB_COMMAND, name: 'list', description: 'List this server’s user-confirmed races and removal IDs' },
    { type: Option.SUB_COMMAND, name: 'source-add', description: 'Alias of /races add: register an official calendar for research (requires TAVILY_API_KEY and GEMINI_API_KEY)', options: sourceOptions },
    { type: Option.SUB_COMMAND, name: 'source-remove', description: 'Remove a watched calendar by its /races sources ID', options: [{ type: Option.STRING, name: 'id', description: 'Exact saved source ID from /races sources', required: true, min_length: 36, max_length: 36 }] },
    { type: Option.SUB_COMMAND, name: 'sources', description: 'List this server’s admin-provided calendars and removal IDs' },
    { type: Option.SUB_COMMAND, name: 'hide', description: 'Hide a series from monthly digests (no API keys needed)', options: [{ type: Option.STRING, name: 'series', description: 'Series name (e.g. F1, IMSA, WEC)', required: true, min_length: 1, max_length: 100 }] },
    { type: Option.SUB_COMMAND, name: 'show', description: 'Show a previously hidden series again (no API keys needed)', options: [{ type: Option.STRING, name: 'series', description: 'Series name (e.g. F1, IMSA, WEC)', required: true, min_length: 1, max_length: 100 }] },
    { type: Option.SUB_COMMAND, name: 'series-list', description: 'List known and saved series with their hidden/visible state' },
  ],
};
