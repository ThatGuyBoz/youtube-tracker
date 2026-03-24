'use strict';

require('dotenv').config();

const { google } = require('googleapis');
const fs         = require('fs');
const path       = require('path');
const open = (...args) => import('open').then(m => m.default(...args));
const http       = require('http');
const url        = require('url');

// ─── OAUTH SETUP ───────────────────────────────────────────────────────────

const CREDENTIALS_PATH = path.join(__dirname, '..', 'credentials.json');
const TOKENS_PATH      = path.join(__dirname, '..', 'tokens.json');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

function getOAuthClient() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    throw new Error('credentials.json not found. Download it from Google Cloud Console.');
  }

  const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH));
  const { client_secret, client_id, redirect_uris } = credentials.web || credentials.installed;

  return new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
}

// Check if we already have a saved token
function loadSavedTokens(auth) {
  if (fs.existsSync(TOKENS_PATH)) {
    const tokens = JSON.parse(fs.readFileSync(TOKENS_PATH));
    auth.setCredentials(tokens);

    // Auto-refresh when token expires
    auth.on('tokens', (newTokens) => {
      if (newTokens.refresh_token) {
        const existing = JSON.parse(fs.readFileSync(TOKENS_PATH));
        existing.refresh_token = newTokens.refresh_token;
        fs.writeFileSync(TOKENS_PATH, JSON.stringify(existing, null, 2));
      }
    });

    return true;
  }
  return false;
}

// Full OAuth login flow — opens browser, waits for callback
async function authenticate() {
  const auth = getOAuthClient();

  if (loadSavedTokens(auth)) {
    console.log('✓ Using saved authentication tokens');
    return auth;
  }

  console.log('\n── YouTube Authentication ──────────────────────────');
  console.log('Opening your browser to log in with Google...\n');

  const authUrl = auth.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });

  // Start a temporary local server to catch the OAuth callback
  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsed = url.parse(req.url, true);

      if (parsed.pathname === '/auth/callback' && parsed.query.code) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html>
            <body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0a0a0a;color:#fff">
              <div style="text-align:center">
                <h2 style="color:#22eeff">✓ Authentication successful</h2>
                <p>You can close this tab and go back to the terminal.</p>
              </div>
            </body>
          </html>
        `);
        server.close();
        resolve(parsed.query.code);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });

    server.listen(3001, () => {
open(authUrl).catch(() => {
  console.log('Could not open browser automatically.');
  console.log('Open this URL manually:\n', authUrl);
});
console.log('Auth URL:', authUrl);
    });

    server.on('error', reject);

    // Timeout after 5 minutes
    setTimeout(() => {
      server.close();
      reject(new Error('Authentication timed out after 5 minutes'));
    }, 5 * 60 * 1000);
  });

  // Exchange code for tokens
  const { tokens } = await auth.getToken(code);
  auth.setCredentials(tokens);

  // Save tokens so we don't need to log in again
  fs.writeFileSync(TOKENS_PATH, JSON.stringify(tokens, null, 2));
  console.log('✓ Authentication complete — tokens saved\n');

  return auth;
}


// ─── YOUTUBE API CALLS ─────────────────────────────────────────────────────

// Get your own channel's details
async function getMyChannel(auth) {
  const youtube = google.youtube({ version: 'v3', auth });

  const response = await youtube.channels.list({
    part: ['snippet', 'statistics', 'contentDetails'],
    mine: true,
  });

  const channel = response.data.items?.[0];
  if (!channel) throw new Error('No channel found for this account');

  return {
    id:            channel.id,
    name:          channel.snippet.title,
    handle:        channel.snippet.customUrl || '',
    description:   channel.snippet.description || '',
    thumbnail_url: channel.snippet.thumbnails?.default?.url || '',
    subscribers:   parseInt(channel.statistics.subscriberCount || 0),
    total_views:   parseInt(channel.statistics.viewCount || 0),
    video_count:   parseInt(channel.statistics.videoCount || 0),
  };
}

// Get all videos from your channel (handles pagination automatically)
async function getChannelVideos(auth, channelId) {
  const youtube  = google.youtube({ version: 'v3', auth });
  const videos   = [];
  let pageToken  = null;

  console.log('  Fetching video list...');

  do {
    const response = await youtube.search.list({
      part:       ['snippet'],
      channelId:  channelId,
      maxResults: 50,
      order:      'date',
      type:       ['video'],
      pageToken:  pageToken || undefined,
    });

    const videoIds = response.data.items.map((item) => item.id.videoId);

    if (videoIds.length > 0) {
      // Get full details for this batch of videos
      const details = await youtube.videos.list({
        part: ['snippet', 'statistics', 'contentDetails'],
        id:   videoIds,
      });

      details.data.items.forEach((video) => {
        videos.push({
          id:            video.id,
          channel_id:    channelId,
          title:         video.snippet.title,
          description:   video.snippet.description || '',
          tags:          JSON.stringify(video.snippet.tags || []),
          thumbnail_url: video.snippet.thumbnails?.medium?.url || '',
          published_at:  video.snippet.publishedAt,
          duration:      video.contentDetails.duration,
          category_id:   video.snippet.categoryId || '',
          // Current stats (will also be saved as snapshot)
          views:    parseInt(video.statistics.viewCount    || 0),
          likes:    parseInt(video.statistics.likeCount    || 0),
          comments: parseInt(video.statistics.commentCount || 0),
        });
      });
    }

    pageToken = response.data.nextPageToken;
    console.log(`  Fetched ${videos.length} videos so far...`);

  } while (pageToken);

  console.log(`  ✓ Total videos found: ${videos.length}`);
  return videos;
}

// Get analytics for a specific video (only works for your own channel)
async function getVideoAnalytics(auth, videoId, startDate, endDate) {
  const youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });

  try {
    const response = await youtubeAnalytics.reports.query({
      ids:        'channel==MINE',
      startDate:  startDate,
      endDate:    endDate,
      metrics:    'estimatedMinutesWatched,averageViewDuration,views,impressions,impressionClickThroughRate,subscribersGained',
      dimensions: 'video',
      filters:    `video==${videoId}`,
    });

    const row = response.data.rows?.[0];
    if (!row) return null;

    return {
      watch_time_mins:    parseFloat(row[1] || 0),
      avg_view_duration:  parseFloat(row[2] || 0),
      views:              parseInt(row[3]   || 0),
      impressions:        parseInt(row[4]   || 0),
      ctr:                parseFloat(row[5] || 0),
      subscribers_gained: parseInt(row[6]   || 0),
    };
  } catch (err) {
    // Analytics might not be available for every video — just return nulls
    return null;
  }
}

// Get channel-level analytics (watch time, impressions etc. for the whole channel)
async function getChannelAnalytics(auth, channelId, startDate, endDate) {
  const youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });

  try {
    const response = await youtubeAnalytics.reports.query({
      ids:       'channel==MINE',
      startDate: startDate,
      endDate:   endDate,
      metrics:   'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost',
    });

    const row = response.data.rows?.[0];
    if (!row) return null;

    return {
      views:              parseInt(row[0]   || 0),
      watch_time_mins:    parseFloat(row[1] || 0),
      avg_view_duration:  parseFloat(row[2] || 0),
      subscribers_gained: parseInt(row[3]   || 0),
      subscribers_lost:   parseInt(row[4]   || 0),
    };
  } catch (err) {
    return null;
  }
}

// ─── EXPORTS ───────────────────────────────────────────────────────────────

module.exports = {
  authenticate,
  getMyChannel,
  getChannelVideos,
  getVideoAnalytics,
  getChannelAnalytics,
};