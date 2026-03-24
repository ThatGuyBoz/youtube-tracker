'use strict';

require('dotenv').config();

const Groq = require('groq-sdk');
const db   = require('./database');

function getClient() {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY not set in .env file');
  }
  return new Groq({ apiKey: process.env.GROQ_API_KEY });
}

async function generateDigest(channelId) {
  const client = getClient();

  const channel   = db.getChannel(channelId);
  const snapshots = db.getChannelSnapshots(channelId, 30);
  const videos    = db.getLatestVideoSnapshots(channelId);
  const velocity  = db.getVideoVelocity(channelId, 7);

  if (!channel) throw new Error('Channel not found');

  const latest    = snapshots[snapshots.length - 1];
  const weekAgo   = snapshots[snapshots.length - 8] || snapshots[0];
  const subGrowth = latest && weekAgo ? latest.subscribers - weekAgo.subscribers : 0;

  const sortedByViews = [...videos].filter((v) => v.views > 0).sort((a, b) => b.views - a.views);
  const topVideos     = sortedByViews.slice(0, 3);
  const bottomVideos  = sortedByViews.slice(-3).reverse();
  const topVelocity   = velocity.slice(0, 3);

  function formatVideo(v) {
    const ctr      = v.ctr ? `CTR: ${(v.ctr * 100).toFixed(1)}%` : '';
    const duration = v.avg_view_duration ? `Avg watch: ${Math.floor(v.avg_view_duration / 60)}m ${Math.floor(v.avg_view_duration % 60)}s` : '';
    const tags     = v.tags ? JSON.parse(v.tags).slice(0, 5).join(', ') : '';
    return `- "${v.title}" | Views: ${(v.views || 0).toLocaleString()} | Likes: ${(v.likes || 0).toLocaleString()} ${ctr} ${duration} ${tags ? `| Tags: ${tags}` : ''}`.trim();
  }

  const prompt = `You are a YouTube growth strategist. Analyse this channel data and provide actionable recommendations.

CHANNEL: ${channel.name}
Subscribers: ${latest?.subscribers?.toLocaleString() || 0}
Subscriber growth this week: ${subGrowth >= 0 ? '+' : ''}${subGrowth}
Total videos: ${videos.length}

TOP PERFORMING VIDEOS (all time):
${topVideos.map(formatVideo).join('\n') || 'No data yet'}

FASTEST GROWING THIS WEEK:
${topVelocity.map((v) => `- "${v.title}" — +${(v.views_gained || 0).toLocaleString()} views`).join('\n') || 'No data yet'}

LOWEST PERFORMING VIDEOS:
${bottomVideos.map(formatVideo).join('\n') || 'No data yet'}

Based on this data, provide a weekly strategy digest with exactly these sections:

1. WHAT'S WORKING
2. WHAT TO MAKE NEXT (3 specific video ideas with titles)
3. WHAT TO IMPROVE
4. THIS WEEK'S PRIORITY (2 sentences max)

Under 400 words. Be direct and specific.`;

  console.log('Generating AI digest with Groq...');

  const response = await client.chat.completions.create({
    model:      'llama-3.3-70b-versatile',
    max_tokens: 1000,
    messages:   [{ role: 'user', content: prompt }],
  });

  const content   = response.choices[0].message.content;
  const weekStart = new Date().toISOString().split('T')[0];

  db.saveDigest({ channel_id: channelId, week_start: weekStart, content });

  console.log('✓ Digest generated and saved');
  return content;
}

module.exports = { generateDigest };