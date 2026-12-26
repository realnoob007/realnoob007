// Inputs are GitHub's public profile and owned public repositories only.
// Output goes to a separate branch so refreshes never change the profile README.
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';

const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token } = process.env;
const login = repo.split('/')[0];
const now = new Date();
const start = new Date(now);
start.setUTCHours(0, 0, 0, 0);
start.setUTCDate(start.getUTCDate() - 363);
const stamp = now.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

async function api(path, method = 'GET', body, allowMissing = false) {
  const res = await fetch('https://api.github.com' + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000)
  });
  if (allowMissing && res.status === 404) return null;
  if (!res.ok) throw new Error(method + ' ' + path + ': ' + res.status);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map(e => e.message).join(', '));
  return json;
}

const query = `query($login: String!, $start: DateTime!, $end: DateTime!, $after: String) {
  user(login: $login) {
    followers { totalCount }
    contributionsCollection(from: $start, to: $end) {
      contributionCalendar { weeks { contributionDays { date contributionCount } } }
    }
    repositories(first: 100, after: $after, privacy: PUBLIC, ownerAffiliations: [OWNER], isFork: false) {
      nodes { stargazerCount forkCount }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const projects = [];
let user, after = null;
do {
  const variables = { login, start: start.toISOString(), end: now.toISOString(), after };
  const { data } = await api('/graphql', 'POST', { query, variables });
  user = data.user;
  projects.push(...user.repositories.nodes);
  const page = user.repositories.pageInfo;
  after = page.hasNextPage ? page.endCursor : null;
} while (after);

const weeks = Array(52).fill(0);
const days = user.contributionsCollection.contributionCalendar.weeks.flatMap(w => w.contributionDays);
assert(days.length && projects.length, 'No profile data');
for (const { date, contributionCount } of days) {
  const i = Math.floor((Date.parse(date) - start.getTime()) / 604800000);
  if (i >= 0 && i < 52) weeks[i] += contributionCount;
}
const sum = values => values.reduce((n, v) => n + v, 0);
const stats = [
  ['Stars', sum(projects.map(p => p.stargazerCount))],
  ['Forks', sum(projects.map(p => p.forkCount))],
  ['Followers', user.followers.totalCount],
  ['Contributions · 52w', sum(weeks)]
];
assert([...weeks, ...stats.map(s => s[1])].every(n => Number.isSafeInteger(n) && n >= 0));
const fmt = n => n.toLocaleString('en-US');
const peak = Math.max(1, ...weeks);
const bars = weeks.map((value, i) => {
  const h = value ? Math.max(3, Math.round(71 * value / peak)) : 2;
  return `<rect x="${33+i*18}" y="${224-h}" width="13" height="${h}" rx="2" fill="${value ? 'url(#scale)' : '#35465f'}"><title>${value} contributions</title></rect>`;
});
const cards = stats.map(([label, value], i) => `<g transform="translate(${33 + i*231} 0)">
  <text y="51" font-size="23" fill="#c4d3e8">${label}</text>
  <text y="108" font-size="49" font-weight="bold" fill="${i === 3 ? '#70ebd9' : '#f5f9ff'}">${fmt(value)}</text>
</g>`);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="283" viewBox="0 0 1000 283" font-family="Arial, Helvetica, sans-serif" role="img">
<title>${stats.map(([k,n]) => fmt(n)+' '+k).join(' · ')}</title>
<defs><linearGradient id="scale" gradientUnits="userSpaceOnUse" x1="33" x2="964" y1="0" y2="0"><stop stop-color="#aa9dfa"/><stop offset=".55" stop-color="#71baff"/><stop offset="1" stop-color="#64ecd5"/></linearGradient></defs>
<rect width="1000" height="283" rx="16" fill="#101c2d"/>
${cards.join('\n')}
<path d="M231 33v77 M462 33v77 M693 33v77" stroke="#33455b"/>
${bars.join('\n')}
<g font-size="18" fill="#c4d3e8">
<text x="33" y="260">Weekly contributions · Last 52 weeks</text>
<text x="964" y="260" text-anchor="end">Updated ${stamp}</text>
</g>
</svg>
`;
const path = '/repos/' + repo + '/contents/dashboard.svg';
const old = await api(path + '?ref=metrics', 'GET', undefined, true);
const previous = old && Buffer.from(old.content, 'base64').toString('utf8');
const withoutTime = s => s.replace(/Updated [^<]+ UTC/, 'Updated');
if (!previous || withoutTime(previous) !== withoutTime(svg)) {
  await api(path, 'PUT', {
    message: 'Refresh public GitHub metrics', branch: 'metrics',
    content: Buffer.from(svg).toString('base64'), sha: old?.sha
  });
  console.log('Published dashboard at ' + stamp);
} else {
  console.log('No metric changes at ' + stamp);
}
