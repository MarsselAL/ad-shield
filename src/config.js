/*
 * Twitch Ad Shield - single source of truth for everything Twitch can change.
 *
 * When Twitch changes something (a marker string, the persisted query hash, a playerType
 * that stops working), this is the ONLY file that should need editing. Every other module
 * (page script, worker, cosmetic script, background, tests) reads these values.
 *
 * Rules for this file:
 *  - Plain data only (strings, numbers, booleans, arrays, plain objects). It is JSON-serialised
 *    into the video worker, so no RegExp objects and no functions. Patterns are strings and are
 *    compiled by the code that uses them.
 *  - Every value carries a comment saying where it came from. "research-technique.md §x" refers
 *    to docs/research-technique.md, "research-github.md" to docs/research-github.md.
 *
 * Loaded as a classic script in: the MAIN world (page), the ISOLATED world (bridge/cosmetic),
 * the background service worker (importScripts), the popup/options pages and the jsc tests.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__;
  if (!ns) {
    ns = {};
    // Non-enumerable so it does not show up when the page enumerates window.
    Object.defineProperty(root, '__TAS__', { value: ns, configurable: true, writable: true, enumerable: false });
  }

  var config = {
    version: '2.0.6',

    // The project's source repository. The popup's "Report a problem" panel opens
    // <repoUrl>/issues/new with the report filled in, only when the user presses "Open GitHub
    // issue" (src/shared/report.js). Same address as README.md and docs/index.html.
    repoUrl: 'https://github.com/MarsselAL/ad-shield',

    // Namespaced key used on every message we exchange (worker <-> page, page <-> bridge).
    // Our own choice; anything not carrying this key is ignored and passed through.
    messageKey: '__tas_v1',

    // DOM event names used between the MAIN-world page script and the ISOLATED-world bridge.
    // Our own choice. Payloads are JSON strings (object details do not cross worlds reliably).
    events: {
      toBridge: 'tas:to-bridge',
      toPage: 'tas:to-page'
    },

    // ---------------------------------------------------------------------------------------
    // Ad detection in media playlists
    // ---------------------------------------------------------------------------------------

    // Substrings that mark a media playlist as containing an ad.
    // Source: research-technique.md §2.1, ryanbr vaft AdSignifiers (R l.64), checked 2026-11-11.
    // A playlist also has an ad when a live playlist lists a segment whose #EXTINF title is not
    // `live`, or one titled Amazon|... (m3u8.hasAds). twitch-maf-ad is NOT an ad marker: see
    // clientAdDaterangeClasses.
    adMarkers: [
      'stitched-ad',
      'EXT-X-CUE-OUT',
      'twitch-stitched'
    ],

    // DATERANGE classes that mark ads (used when classifying / removing DATERANGE lines).
    // Source: research-technique.md §2.1 (same list as adMarkers, class form) and
    // research-github.md "How current Twitch ads are delivered" (twitch-stitched-ad).
    // 'twitch-trigger' was removed on 2026-11-11: a live probe showed it in EVERY playlist of a
    // live channel (all playerTypes, zero ad segments), so treating it as an ad was a false positive.
    adDaterangeClasses: ['twitch-stitched-ad'],

    // Client-side ads: the player shows a separate ad video beside the stream; the playlist keeps
    // only `live` segments (TTV-AB issue #98). Not an ad signal: no backup search, no stripping;
    // the playlist passes through untouched. When a playlist is stripped for real (stitched) ads,
    // these DATERANGE lines are kept with their tracking URLs neutralised (adUrlAttributePattern).
    clientAdDaterangeClasses: ['twitch-maf-ad'],
    // Client-side ad slot markers removed from every media playlist given to the player (with
    // settings.blockClientAds): DATERANGE lines of clientAdDaterangeClasses, or of no known class
    // whose ID starts with one of these prefixes. The player reads them to start a separate ad
    // video beside the stream; since ~2026-11-25 that ad can shrink the stream into a corner
    // (TTV-AB 28.0.0 changelog "removes Twitch's client-side ad slot markers", #108; ideas only).
    // Segments and numbering are untouched. Empty until a live capture shows another ID form.
    clientAdDaterangeIdPrefixes: [],

    // DATERANGE classes that appear in normal playlists and are NOT ads. Lines with these
    // classes are ignored by detection and kept by stripping.
    // Source: research-technique.md §2.1 (R l.68).
    ignoredDaterangeClasses: ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-trigger', 'timestamp'],

    // Strings that mark an ad break as a midroll (otherwise it is treated as a preroll).
    // Source: research-technique.md §2.2 (IsMidroll in P/R).
    midrollMarkers: ['"MIDROLL"', '"midroll"'],

    // Live content segments have this in their #EXTINF title ("#EXTINF:2.000,live").
    // An #EXTINF without it, in a live playlist, is an ad segment.
    // Source: research-technique.md §2.3.
    liveSegmentTitle: 'live',

    // #EXTINF titles that start with this are ad segments ("Amazon|<id>", "FT|<n>-<n>-<n>").
    // Source: research-github.md "How current Twitch ads are delivered" item 1 (Purple B-007..B-009);
    // FT|: docs/research-2026-11-21-twitch.md §2 (Purple T-203).
    adSegmentTitlePrefixes: ['Amazon', 'FT|'],
    // #EXTINF titles matching one of these (RegExp source strings) are ad segments: bare
    // 10-digit ad ids. Source: docs/research-2026-11-21-twitch.md §2 (Purple T-203).
    // These and the prefixes also apply where the not-`live` rule does not (VOD playlists).
    adSegmentTitlePatterns: ['^[0-9]{10,}$'],

    // Segment URL substrings that identify ad media.
    // Source: research-technique.md §2.1 (R l.69).
    adSegmentUrlPatterns: ['/adsquared/', '/_404/', '/processing'],

    // Low-latency prefetch tag, removed whenever a playlist has ads.
    // Source: research-technique.md §2.3.
    prefetchTag: '#EXT-X-TWITCH-PREFETCH:',

    // Ad attribute names whose URL values are neutralised in kept DATERANGE lines (tracking URLs).
    // Source: research-technique.md §2.1 (R l.1218). Stored as a RegExp source string.
    adUrlAttributePattern: '(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")',

    // ---------------------------------------------------------------------------------------
    // Access tokens (GQL) and usher
    // ---------------------------------------------------------------------------------------

    gql: {
      // Source: research-technique.md §1.1.
      url: 'https://gql.twitch.tv/gql',
      // Public web Client-ID used by twitch.tv itself. Source: research-technique.md §1.1.
      clientId: 'kimne78kx3ncx6brgo4mv6wki5h1ko',
      operationName: 'PlaybackAccessToken',
      // Persisted query hashes for PlaybackAccessToken, tried in order: on a
      // "PersistedQueryNotFound" answer the next one is used (gql.fetchToken), and the page keeps
      // using the one that answered. 0828119d...: the current hash, honours `platform` (Purple
      // docs/server/tokens.md B-030, docs/research-2026-11-21-twitch.md §2). ed230aa1...: the
      // older one (research-technique.md §1.1, pixeltris and ryanbr vaft), ignores `platform`.
      persistedQueryHashes: [
        '0828119ded1c13477966434e15800ff57ddacf13ba1911c129dc2200705b0712',
        'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'
      ],
      // playerType that uses platform "android" instead of "web". Source: research-technique.md §1.1/§4.1.
      androidPlatformPlayerTypes: ['autoplay'],
      // Headers copied from the page's own GQL requests. Source: research-technique.md §1.1.
      capturedHeaders: ['client-id', 'device-id', 'x-device-id', 'authorization', 'client-integrity', 'client-version', 'client-session-id']
    },

    // The playerType the page's own (main) live token request is rewritten to.
    // Source: research-technique.md §3 item 7 and research-github.md item 5 ("site" tokens and
    // parent_domains yield fake ads; vaft/Purple ask as "popout"). Set to '' to disable rewriting.
    forcedPlayerType: 'popout',
    // Only page token requests with this playerType are rewritten (we leave embed / pbp alone).
    // Our conservative choice, see docs/ARCHITECTURE.md.
    forcedPlayerTypeFrom: ['site'],
    // Query parameters removed from the usher master URL when forcedPlayerType is active.
    // Source: research-technique.md §1.2 (vaft deletes parent_domains).
    usherDropParams: ['parent_domains'],

    // Usher master playlist URL patterns (RegExp source strings).
    // Source: research-technique.md §1.2 (/api/channel/hls/ and /api/v2/channel/hls/).
    usherLivePattern: '^https://usher\\.ttvnw\\.net/api/(?:v2/)?channel/hls/([^/?#]+)\\.m3u8',
    // VOD masters: no backups (no ad-free alternative), detection + strip only. Our choice.
    usherVodPattern: '^https://usher\\.ttvnw\\.net/(?:api/(?:v2/)?)?vod/([^/?#]+)\\.m3u8',
    // Masters containing this are the mini player above chat; left untouched.
    // Source: research-technique.md §3 item 4(c).
    usherIgnoreSubstrings: ['picture-by-picture'],

    // Client-side ad requests (CSAI): the page or its video worker asks Twitch's ad server for
    // an ad. Answered locally with a successful "no ad" (empty VAST, 200; settings.blockClientAds) on
    // live and VOD. 2.0.0 let live requests go out (a *failed* request is the likely trigger of the
    // "you're running ad block" notice, docs/research-2026-11-22-twitch-wall.md), but then the ad
    // played (2026-11-22: page fetch edge.ads.twitch.tv/ads -> olv-ad-player -> Amazon mp4).
    // Until 2.0 a DNR ruleset (client_ads) blocked edge.ads.twitch.tv and apstag.js on every page.
    // Source: TTV-AB src/modules/hooks.ts _isClientSideAdRequestUrl (origins and paths).
    clientAdOrigins: ['https://edge.ads.twitch.tv', 'https://vaes.amazon-adsystem.com'],
    clientAdPaths: ['/ads', '/ads/format', '/2018-01-01/3p/ads'],
    // GQL operations that fetch a client-side ad (settings.blockClientAds): the request goes out,
    // and the answer's data.fetchAds.ads.vast is replaced with the empty VAST (m3u8.EMPTY_VAST;
    // gql.neutraliseFetchAds, src/page/page.js). Source: live run 2026-11-23 jynxzi
    // (FetchAdsService_FetchAds answered an OUTSTREAM_MIRROR_PBYP_VIDEO VAST that then played
    // above chat, "Ad 1 of 2").
    clientAdGqlOperations: ['FetchAdsService_FetchAds'],
    // VOD pages: www.twitch.tv/videos/<id>; the embedded player with ?video=<id>.
    vodPagePathPattern: '^/videos/\\d+',
    vodPageQueryParam: 'video',

    // Backup playerType order: embed, site, mobile_web, popout, then autoplay as a last resort.
    // A backup is used at the resolution the player chose (m3u8.pickVariant), except a
    // lastResortPlayerTypes one: autoplay (platform android) is capped at 360p (vaft #450), so it
    // is a low-quality bridge (TTV AB "Low Quality Fallback", docs/research-2026-11-21-twitch.md
    // §3 item 4), used only when every other type has answered without a clean playlist, and
    // never pinned (the HD types are asked again once their lockout ends). forcedPlayerType (the
    // page's own token type) is skipped by the processor, so popout is only tried when the
    // rewrite is off. Live 2026-11-19 (kaicenat preroll): site/popout/mobile_web ad-only, embed
    // clean at 1080p.
    backupPlayerTypes: ['embed', 'site', 'mobile_web', 'popout', 'autoplay'],
    // Earlier default orders (1.x, then 2.0, then 2.0 without autoplay). A stored list equal to
    // one of these was never chosen by the viewer (the background stores normalised defaults on
    // install), so settings.normalize replaces it with the current default.
    previousDefaultPlayerTypes: [['site', 'popout', 'mobile_web', 'embed', 'autoplay'], ['popout', 'embed', 'site', 'mobile_web'], ['embed', 'site', 'mobile_web', 'popout']],
    // playerTypes the options page accepts. The first five are research-technique.md §4.1,
    // frontpage is research-github.md (Purple B-012), picture-by-picture is video-swap-new (§4.1).
    knownPlayerTypes: ['site', 'popout', 'mobile_web', 'embed', 'autoplay', 'frontpage', 'picture-by-picture'],
    // Must be last in a viewer's own list if present (options page validation). The processor
    // accepts them at a lower resolution, only after every other type failed, and never pins them.
    // Source: research-technique.md §4.1 (endless loading when autoplay is the committed backup).
    lastResortPlayerTypes: ['autoplay'],
    // Low-quality bridge types for the "twitchAdQuality: 'low'" setting (the default since
    // 2026-11-21, 1.x behaviour): during a stitched ad break they are asked together with the HD
    // types and the first clean answer of any type is served at once (an HD one when both land
    // in the same turn); a clean HD type found later replaces the bridge, at most once per break.
    // Taken from here, never from the viewer's playerTypes list. Used at any resolution of the
    // player's codec family (m3u8.pickVariant anyResolution) and never pinned.
    // autoplay: 360p, platform android (gql.androidPlatformPlayerTypes; vaft #450).
    // picture-by-picture: the mini-player type (research-technique.md §4.1, video-swap-new). Our
    // own backup requests use the worker's unhooked fetch, so usherIgnoreSubstrings (meant for
    // the page's mini player masters) does not touch them.
    bridgePlayerTypes: ['autoplay', 'picture-by-picture'],
    maxPlayerTypes: 8,

    // Codec prefixes. Source: research-technique.md §4.3 (avc*/av0* vs hev*/hvc*; AV1 is av01).
    avcCodecPrefixes: ['avc1', 'avc3'],
    hevcCodecPrefixes: ['hev1', 'hvc1'],
    av1CodecPrefixes: ['av01'],

    // ---------------------------------------------------------------------------------------
    // Timeouts and limits (our choices; research-technique.md §4.1/§4.4/§5 give the ranges)
    // ---------------------------------------------------------------------------------------
    tokenTimeoutMs: 5000,            // page GQL token request
    fetchTimeoutMs: 5000,            // backup usher/media fetch from the worker
    maxBackupTypesPerPoll: 5,        // max playerTypes tried for one playlist poll
    playerTypeLockoutMs: 5000,       // a failed type is skipped for this long (R: 5 s, §4.1)
    backupMasterTtlMs: 60000,        // cached backup master per type
    // One media-playlist poll waits at most this long for the backup search; then the stripped
    // playlist is served and the search goes on in the background (one per channel). The
    // player's buffer must not drain while we wait. Our choice (Twitch polls about every 2 s).
    backupPollDeadlineMs: 1800,
    // Clean native polls in a row needed before leaving a backup (debounces native<->backup flapping).
    nativeSwitchBackPolls: 2,
    // At most one 'segment-repeat' event per channel per this interval (repeat detector).
    repeatEventMinIntervalMs: 20000,
    // Player-facing numbering of rewritten live media playlists (m3u8.resequence). Segments
    // are identified by their live number (#EXT-X-TWITCH-LIVE-SEQUENCE + index, docs/
    // research-2026-11-13.md C1/F1) where known, else by URL, and keep the number they were
    // first given; new segments get the next number, so MEDIA-SEQUENCE / DISCONTINUITY-SEQUENCE
    // stay continuous and monotonic across native, stripped and backup playlists.
    sequencer: {
      maxWindow: 30,                 // segments remembered for re-serving
      minSegments: 3,                // a served playlist lists at least this many (if known)
      maxSeen: 400,                  // segment identities remembered
      overlapToleranceMs: 250,       // no live number: a new segment ending this close to what was given is a repeat (skipped)
      gapToleranceMs: 1500,          // a date-time jump bigger than this gets a DISCONTINUITY
      repeatToleranceMs: 500         // an appended segment starting this far before the given end = repeat (event)
    },
    // fMP4 channels (#EXT-X-MAP), all-ad poll, no clean backup. Blank answers cannot stand in for
    // fMP4 media the way MPEG-TS null packets do (a Chromium player stops with "error 4000",
    // TTV-AB 28.0.0, ideas only), so the player is held silently instead (docs/ARCHITECTURE.md
    // "Silent hold"): a player that has segments gets the newest ones it already has again (it
    // plays out its buffer and waits); a fresh player's poll is held up to maxMs while the native
    // playlist is fetched again every pollMs and the backups are asked again, then the native
    // playlist is blanked with the ad's real init segment. Our choice: maxMs stays well under a
    // player's playlist request timeout (Twitch polls about every 2 s).
    fmp4Hold: {
      maxMs: 6000,
      pollMs: 2000
    },
    adSegmentCacheTtlMs: 120000,     // ad segment URLs remembered (P/R: 120 s, §2.3)
    maxTrackedPlaylists: 200,        // memory bound for playlist/variant maps

    // Playback health (page, src/page/health.js). docs/DESIGN-v2.md "Metrics" / "The one nudge".
    health: {
      sampleMs: 2000,                // sample the main <video> this often, only while it plays
      reportMs: 30000,               // at most one 'health' event (debug only) per this long
      nudge: {
        windowAfterSwitchMs: 30000,  // only this soon after a playlist switch (vaft #476/#492)
        frozenMs: 5000,              // playhead not advancing this long ...
        minBufferAheadSec: 1,        // ... with at least this much buffered ahead = wedged
        minIntervalMs: 60000,        // at most one nudge per this long (and one per ad break)
        userGestureWindowMs: 1500    // a click/key on the player this recently: leave it alone
      }
    },

    // Recovery countdown (page, src/page/recovery.js): when the main <video> is stuck and the one
    // nudge did not help, a 5 s countdown the viewer can cancel, then the tab reloads. Idea from
    // TTV-AB 28.0.2 (changelog only). "Stuck": tab visible, video not paused by the viewer, the
    // playhead has not advanced for stuckMs of visible, unthrottled time (samples more than
    // maxSampleGapMs apart, i.e. a throttled background tab, restart the clock, and the first
    // visibleGraceMs after the tab is shown never count), or video.error is set. The countdown
    // waits while the viewer types in chat (typingWindowMs), while the video is paused and while
    // picture-in-picture is on; it stops when the playhead moves again. At most once per tab per
    // minIntervalMs (sessionStorage, so it survives the reload itself). Our numbers.
    recovery: {
      stuckMs: 15000,
      countdownMs: 5000,
      minIntervalMs: 600000,
      typingWindowMs: 4000,
      maxSampleGapMs: 5000,
      visibleGraceMs: 10000,
      storageKey: 'tas:recovery-at'
    },

    // Selectors for the player's main <video> and its container (user-gesture tracking).
    player: {
      videoSelector: 'video',
      playerContainerSelector: '.video-player'
    },

    // Tiny valid responses served for ad segment fetches (research-technique.md §3 item 4(a)).
    // .ts: one MPEG-TS null packet (188 bytes, PID 0x1FFF). Other: a 40-byte MP4 'ftyp' box.
    // Without a telling extension the playlist's container decides (fMP4 if it has #EXT-X-MAP).
    // Stripped playlists list no ad segment; a blanked one (the thin case, m3u8.blankAds: no
    // clean backup and stripping would leave too little) lists them all and the player gets
    // these answers for them (Purple 2.8.0 / vaft). Kept deliberately media-free: a generated
    // silent/black segment cannot match the stream's codec parameters without parsing it, and a
    // mismatch is a decode error, while demuxers drop null packets. See
    // docs/ARCHITECTURE.md "Ad segment answers".
    blankTsBase64: 'Rx//EP////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8=',
    blankMp4Base64: 'AAAAKGZ0eXBtcDQyAAAAAG1wNDJtcDQxaXNvbWlzbzJhdmMxZGFzaA==',

    // ---------------------------------------------------------------------------------------
    // Frames and pages
    // ---------------------------------------------------------------------------------------
    // Sub-frames are skipped unless they are the Twitch player. Source: research-technique.md §3 item 6.
    allowedFrameHosts: ['player.twitch.tv', 'embed.twitch.tv'],
    allowedFramePathPrefix: '/embed/',
    // Clip pages have no HLS ads; skipped. Source: research-technique.md §3 item 6.
    skipPathPattern: '^/[^/]+/clip/',

    // ---------------------------------------------------------------------------------------
    // Cosmetic (ISOLATED world)
    // ---------------------------------------------------------------------------------------
    cosmetic: {
      // Standalone ad <video> elements beside the player / in chat since ~July 2026.
      // Source: research-technique.md §7 (uAssets quick-fixes l.511-512:
      // video[src^="https://m.media-amazon.com"]) and research-github.md item 4.
      adVideoSelectors: ['video[src*="media-amazon.com"]', 'video[src*="amazon-adsystem.com"]'],
      // Hosts checked on a playing video's currentSrc (covers <source> children).
      adVideoHosts: ['media-amazon.com', 'amazon-adsystem.com'],
      // Twitch overlay selectors, hidden with display:none. Only verified ones:
      //  - the player's ad backdrop: an empty, class-less div with an inline dark background
      //    (rgb(25,23,28)) as first child of .video-player__overlay, rendered by Twitch's React
      //    player. When the ad video it backs is hidden/paused, Twitch never removes it and it
      //    covers the playing stream (sound, black picture). Seen on Windows Chrome, 2026-11-17.
      overlaySelectors: ['.video-player__overlay > div:empty:not([class])[style]'],
      // Display ads beside / below the player (stream display ads, banners). Hidden with
      // display:none and any <video> inside is muted and paused, but never a container that is,
      // or holds, the stream's player (playerAreaSelector): .stream-display-ad can be a class
      // of the wrapper around the player (TTV-AB only resets that one). Source: TTV-AB
      // src/modules/hooks.ts _POST_AD_*_SELECTORS (docs/research-2026-11-22-twitch-wall.md §2).
      displayAdSelectors: [
        '[data-test-selector="display-ad"]',
        '[data-test-selector="ad-banner"]',
        '[data-a-target="ads-banner"]',
        'iframe[title="Stream Display Ad"]',
        '.stream-display-ad'
      ],
      playerAreaSelector: '.video-player, [data-a-target="video-player"]',
      throttleMs: 300
    },

    // Badge colour (our choice).
    badgeColor: '#6b46c1',

    // Signed hotfix channel (docs/HOTFIX.md, src/background/hotfix.js, src/shared/hotfix.js).
    // Data only: a signed file may adjust parameters of features already in the package, never
    // add code. url / revokeUrl: GitHub Pages of this repo (docs/hotfix/, published from the
    // docs/ folder of main; docs/hotfix-publishing.md). HTTP 404 on either file means "nothing
    // published" (packaged data); a host ending in .invalid would switch the channel off.
    // publicKeys: key id -> base64 raw 32-byte Ed25519 public key (tools/hotfix_sign.mjs keygen;
    // the private key never enters the repo). checkHours: how often the two files are fetched
    // (chrome.alarms), only while the extension is on and "Update filter lists automatically" is on.
    hotfix: {
      url: 'https://marsselal.github.io/ad-shield/hotfix/hotfix.json',
      revokeUrl: 'https://marsselal.github.io/ad-shield/hotfix/revoke.json',
      publicKeys: {
        'ed1-b976e291aaf7': 'v4byOwwOIahlrracXPYRRVTnuOz07FrutRaoKCv6La4='
      },
      checkHours: 6
    }
  };

  (function deepFreeze(o) {
    Object.freeze(o);
    Object.keys(o).forEach(function (k) {
      if (o[k] && typeof o[k] === 'object' && !Object.isFrozen(o[k])) deepFreeze(o[k]);
    });
  })(config);

  ns.config = config;
})(typeof globalThis !== 'undefined' ? globalThis : this);
