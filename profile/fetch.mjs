// Reads public GitHub data and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (path) => new URL(path, import.meta.url);
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN, so nothing was fetched. The cards will use sample data.');
  process.exit(0);
}

const { username, contributionsSince } = JSON.parse(await readFile(here('config.json'), 'utf8'));

async function query(text, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: text, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  if (body.errors) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

const { user } = await query(
  `query ($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
      }
    }
  }`,
  { login: username },
);
if (!user) throw new Error(`No GitHub user called ${username}`);

// Commits are only counted per year, so add up every year with activity.
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const data = await query(
    `query ($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) { contributionsCollection(from: $from, to: $to) { totalCommitContributions } }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  commits += data.user.contributionsCollection.totalCommitContributions;
}

let repos = 0;
let stars = 0;
const languages = {};
for (let cursor = null, more = true; more; ) {
  const data = await query(
    `query ($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } }
          }
        }
      }
    }`,
    { login: username, cursor },
  );
  const page = data.user.repositories;
  repos = page.totalCount;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
  }
  more = page.pageInfo.hasNextPage;
  cursor = page.pageInfo.endCursor;
}

const levels = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
// The calendar can only be read a year at a time. Keep the days from contributionsSince up to today.
const today = new Date().toISOString().slice(0, 10);
const days = [];
for (let year = Number(contributionsSince.slice(0, 4)); year <= Number(today.slice(0, 4)); year++) {
  const data = await query(
    `query ($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar { weeks { contributionDays { date contributionCount contributionLevel } } }
        }
      }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  for (const week of data.user.contributionsCollection.contributionCalendar.weeks) {
    for (const d of week.contributionDays) {
      if (d.date.startsWith(`${year}-`) && d.date >= contributionsSince && d.date <= today) {
        days.push({ date: d.date, count: d.contributionCount, level: levels[d.contributionLevel] });
      }
    }
  }
}
const data = {
  commits,
  pullRequests: user.pullRequests.totalCount,
  issues: user.issues.totalCount,
  stars,
  repos,
  followers: user.followers.totalCount,
  languages,
  totalContributions: days.reduce((sum, d) => sum + d.count, 0),
  days,
};

await mkdir(here('data/'), { recursive: true });
await writeFile(here('data/github.json'), JSON.stringify(data, null, 2) + '\n');
console.log(`Saved ${data.totalContributions} contributions and ${repos} repos for ${username}.`);
