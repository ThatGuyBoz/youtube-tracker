'use strict';

require('dotenv').config();

const youtube  = require('./youtube');
const db       = require('./database');

// ─── DATE HELPERS ──────────────────────────────────────────────────────────

function today() {
  return new Date().toISOString().split('T')[0];
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split('T')[0];
}


// ─── MAIN SYNC ─────────────────────────────────────────────────────────────

async function syncChannel() {
  console.log('\n── YouTube Sync ─────────────────────────────────────');
  console.log(`Started: ${new Date().toLocaleString()}\n`);

  let auth;
  try {
    auth = await youtube.authenticate();
  } catch (err) {
    console.error('Authentication failed:', err.message);
    return { success: false, error: err.message };
  }

  // ── Step 1: Channel info ──────────────────────────────────────────────

  console.log('Step 1/4 — Fetching channel info...');
  let channelData;
  try {
    channelData = await youtube.getMyChannel(auth);
  } catch (err) {
    console.error('Failed to fetch channel:', err.message);
    return { success: false, error: err.message };
  }

  // Save channel record
  db.upsertChannel({
    id:            channelData.id,
    name:          channelData.name,
    handle:        channelData.handle,
    description:   channelData.description,
    thumbnail_url: channelData.thumbnail_url,
  });

  // Save today's channel snapshot
  db.saveChannelSnapshot({
    channel_id:   channelData.id,
    snapshot_date: today(),
    subscribers:  channelData.subscribers,
    total_views:  channelData.total_views,
    video_count:  channelData.video_count,
  });

  console.log(`  ✓ Channel: ${channelData.name}`);
  console.log(`  ✓ Subscribers: ${channelData.subscribers.toLocaleString()}`);
  console.log(`  ✓ Total views: ${channelData.total_views.toLocaleString()}\n`);


  // ── Step 2: Videos ────────────────────────────────────────────────────

  console.log('Step 2/4 — Fetching videos...');
  let videos;
  try {
    videos = await youtube.getChannelVideos(auth, channelData.id);
  } catch (err) {
    console.error('Failed to fetch videos:', err.message);
    return { success: false, error: err.message };
  }

  // Save each video and its public stats as today's snapshot
  for (const video of videos) {
    db.upsertVideo({
      id:            video.id,
      channel_id:    video.channel_id,
      title:         video.title,
      description:   video.description,
      tags:          video.tags,
      thumbnail_url: video.thumbnail_url,
      published_at:  video.published_at,
      duration:      video.duration,
      category_id:   video.category_id,
    });

    db.saveVideoSnapshot({
      video_id:          video.id,
      channel_id:        video.channel_id,
      snapshot_date:     today(),
      views:             video.views,
      likes:             video.likes,
      comments:          video.comments,
      watch_time_mins:   0,
      avg_view_duration: 0,
      impressions:       0,
      ctr:               0,
      subscribers_gained: 0,
    });
  }

  console.log(`  ✓ Saved ${videos.length} videos\n`);


  // ── Step 3: Analytics (private data) ─────────────────────────────────

  console.log('Step 3/4 — Fetching analytics data...');
  const start = daysAgo(2);  // Yesterday's data is the most complete
  const end   = daysAgo(1);
  let analyticsCount = 0;

  // Fetch analytics for each video — throttle slightly to avoid quota issues
  for (const video of videos) {
    try {
      const analytics = await youtube.getVideoAnalytics(auth, video.id, start, end);

      if (analytics) {
        // Update yesterday's snapshot with the full analytics data
        db.saveVideoSnapshot({
          video_id:          video.id,
          channel_id:        video.channel_id,
          snapshot_date:     end,
          views:             analytics.views || video.views,
          likes:             video.likes,
          comments:          video.comments,
          watch_time_mins:   analytics.watch_time_mins,
          avg_view_duration: analytics.avg_view_duration,
          impressions:       analytics.impressions,
          ctr:               analytics.ctr,
          subscribers_gained: analytics.subscribers_gained,
        });
        analyticsCount++;
      }

      // Small delay to be polite to the API
      await sleep(100);
    } catch (err) {
      // Don't fail the whole sync if one video's analytics fail
      console.log(`  Warning: Could not fetch analytics for "${video.title}"`);
    }
  }

  console.log(`  ✓ Analytics fetched for ${analyticsCount} videos\n`);


  // ── Step 4: Summary ───────────────────────────────────────────────────

  console.log('Step 4/4 — Building summary...');

  const velocity = db.getVideoVelocity(channelData.id, 7);
  const topVideo = velocity[0];

  console.log('\n── Sync Complete ────────────────────────────────────');
  console.log(`Channel:     ${channelData.name}`);
  console.log(`Subscribers: ${channelData.subscribers.toLocaleString()}`);
  console.log(`Videos:      ${videos.length}`);
  if (topVideo) {
    console.log(`Top video (7d): "${topVideo.title}" — +${topVideo.views_gained?.toLocaleString() || 0} views`);
  }
  console.log(`Finished:    ${new Date().toLocaleString()}\n`);

  return {
    success:     true,
    channel:     channelData,
    videoCount:  videos.length,
    syncedAt:    new Date().toISOString(),
  };
}


// ─── HELPERS ───────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


// ─── EXPORTS ───────────────────────────────────────────────────────────────

module.exports = { syncChannel };


// Allow running directly: node server/sync.js
if (require.main === module) {
  syncChannel().catch(console.error);
}