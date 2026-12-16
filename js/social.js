// js/social.js — the Monochrome social surface: instance feed, direct messages,
// group chats, follows, mutes, pins, and presence. Data lives in PocketBase
// (social_* collections); realtime via subscriptions with a polling fallback.

import { pb } from './accounts/config.js';
import { authManager } from './accounts/auth.js';
import { escapeHtml, getTrackArtists, safeHref } from './utils.js';
import { showNotification } from './downloads.js';
import { playSharedItem } from './share.js';
import { icon } from './social-icons.js';
import { SocialFeed } from './social-feed.js';
import { SocialBand } from './social-band.js';
import { applyTints, cachedCoverColor, coverColor, patchKeyed, pulse, reducedMotion } from './social-dom.js';
import { isMutualFriend, reconcileSentMessage } from './social-state.js';
import { shareSheet, bindShareSheetRecipientClicks } from './social-share-sheet.js';
import {
    avatarFor,
    dayKey,
    displayName,
    formatClock,
    formatDayLabel,
    formatDuration,
    formatListTime,
    formatRelativeTime,
    handleFor,
    itemTitle,
    parseJson,
    presenceState,
    profileHref,
    sharePayload,
} from './social-utils.js';

const PRESENCE_HEARTBEAT_MS = 30_000;
const PRESENCE_PROGRESS_MS = 15_000;
const SOCIAL_POLL_MS = 15_000;
const GROUP_MESSAGE_GAP_MS = 4 * 60_000;
const DESK_ROWS = 5;
const KIND_LABEL = { track: 'Track', album: 'Album', artist: 'Artist', userplaylist: 'Playlist' };
const COVER_ERROR = `onerror="if(this.crossOrigin){this.removeAttribute('crossorigin');this.src=this.src}else{this.hidden=true}"`;

function snippetPlayIcon(playing = false) {
    return `<span class="social-share-play"><svg class="social-share-morph-play-icon" viewBox="0 0 24 24" aria-hidden="true">${
        playing
            ? '<path d="M7 5.5H10.5V18.5H7Z"></path><path d="M13.5 5.5H17V18.5H13.5Z"></path>'
            : '<path d="M8 5.5L19 12L8 18.5Z"></path>'
    }</svg></span>`;
}

function messageFileUrl(record, filename, thumb = '') {
    if (!filename) return '';
    if (typeof filename === 'string' && (filename.startsWith('http') || filename.startsWith('blob:'))) return filename;
    const options = thumb ? { thumb } : {};
    if (pb.files?.getUrl) return pb.files.getUrl(record, filename, options);
    if (pb.files?.getURL) return pb.files.getURL(record, filename, options);
    const collection = record.collectionId || record.collectionName || 'social_messages';
    return `/api/files/${collection}/${record.id}/${filename}`;
}

function conversationTitle(conversation, profiles, meId) {
    if (conversation.type === 'group') return conversation.name || 'Group chat';
    const other = (conversation.members || []).find((member) => member !== meId);
    return displayName(profiles.get(other));
}

function conversationAvatar(conversation, profiles, meId) {
    if (conversation.type === 'group') return messageFileUrl(conversation, conversation.avatar, '160x160');
    const other = (conversation.members || []).find((member) => member !== meId);
    return avatarFor(profiles.get(other));
}

function groupAvatarHTML(conversation, profiles, size = '') {
    const avatar = conversationAvatar(conversation, null, null);
    const sizeClass = size ? ` is-${size}` : '';
    if (avatar) {
        return `<img class="social-group-avatar${sizeClass}" src="${escapeHtml(avatar)}" alt="" loading="lazy" />`;
    }
    // A group shows the people you are talking to, never your own face.
    const memberAvatars = (conversation.members || [])
        .filter((member) => member !== pb.authStore.model?.id)
        .map((member) => profiles?.get(member))
        .filter(Boolean)
        .slice(0, 4);
    if (memberAvatars.length) {
        return `<span class="social-group-collage${sizeClass} has-${memberAvatars.length}" aria-hidden="true">${memberAvatars
            .map((profile) => `<img src="${escapeHtml(avatarFor(profile))}" alt="" loading="lazy" />`)
            .join('')}</span>`;
    }
    return `<span class="social-group-tile${sizeClass}" aria-hidden="true">${icon.users(size === 'large' ? 24 : size === 'small' ? 14 : 18)}</span>`;
}

function previewFor(message) {
    if (!message) return 'No messages yet';
    if (message.body) return message.body;
    const kind = message.kind || 'text';
    if (kind === 'image') return 'Photo';
    if (kind === 'snippet') return `Snippet: ${parseJson(message.payload)?.title || ''}`;
    if (['track', 'album', 'artist'].includes(kind)) {
        const payload = parseJson(message.payload);
        return payload ? `${itemTitle(kind, payload)}` : kind;
    }
    return 'Message';
}

export class SocialManager {
    constructor() {
        this.api = null;
        this.player = null;
        this.feed = null;
        this.band = null;
        this.tickStates = new Map();
        this.keyAlias = new Map();
        this.renderedThread = null;
        this.profiles = new Map();
        this.presence = new Map();
        this.following = new Set();
        this.followers = new Set();
        this.blocked = new Set();
        this.blockRecords = new Map();
        this.conversations = new Map();
        this.messagesByConversation = new Map();
        this.muted = new Set();
        this.muteRecords = new Map();
        this.readState = new Map();
        this.pins = [];
        this.activeId = null;
        this.tab = 'feed';
        this.infoOpen = false;
        this.shareItems = new Map();
        this.pendingShare = null;
        this.attachments = [];
        this.activeSnippet = null;
        this.unsubscribe = [];
        this.initialized = false;
        this.bound = false;
        this.realtimeEnabled = false;
        this.initializing = null;
        this.loadPromise = null;
        this.heartbeat = null;
        this.poller = null;
        this.clockTimer = null;
        this.lastPresenceProgress = 0;
        this.tempCounter = 0;
    }

    get userId() {
        return authManager.user?.$id || pb.authStore.model?.id || null;
    }

    get me() {
        return this.profiles.get(this.userId) || null;
    }

    async initialize(api, player) {
        if (this.initializing) return this.initializing;
        this.initializing = this._initialize(api, player);
        try {
            await this.initializing;
        } finally {
            this.initializing = null;
        }
    }

    async _initialize(api, player) {
        this.api = api;
        this.player = player;
        this.feed = new SocialFeed(this);
        this.band = new SocialBand(this);
        if (!this.bound) this.bindUI();
        shareSheet.bind({
            getRecipients: () => this.shareRecipients(),
            ensureConversation: (userId) => this.ensureConversation(userId),
            sendToConversation: (conversationId, data) => this.sendToConversation(conversationId, data),
            resolveTrack: (trackId) => this.api.getTrackMetadata(trackId),
            toPayload: (kind, item) => sharePayload(kind, item),
            nowPlaying: () => {
                const track = this.player?.currentTrack;
                return track ? { raw: track, title: track.title, subtitle: getTrackArtists(track) } : null;
            },
            searchMusic: (query) => this.api.search(query),
        });
        bindShareSheetRecipientClicks();
        this.attachPlayerPresence();

        if (!this.userId) {
            this.renderSignedOut();
            return;
        }
        await this.syncCurrentProfile().catch((error) => console.warn('[Social] Profile sync failed:', error));
        await this.refreshAll();
        this.feed.bind();
        this.startHeartbeat();
        this.startPolling();
        this.startClock();
        this.subscribeRealtime().catch((error) => {
            this.realtimeEnabled = false;
            console.warn('[Social] Realtime unavailable, using polling:', error);
        });
        this.initialized = true;
    }

    async syncCurrentProfile(source = null) {
        const uid = this.userId;
        if (!uid) return null;

        let profile = source;
        if (!profile) {
            const result = await pb.collection('DB_users').getList(1, 1, {
                filter: `firebase_id="${uid}"`,
                fields: 'username,display_name,avatar_url,banner,status,about,website',
            });
            profile = result.items[0] || {};
        }

        const data = {
            user: uid,
            username: profile.username || pb.authStore.model?.name || pb.authStore.model?.email?.split('@')[0] || '',
            display_name: profile.display_name || profile.name || '',
            avatar_url: profile.avatar_url || '',
            banner: profile.banner || '',
            status: profile.status || '',
            about: profile.about || '',
            website: profile.website || '',
        };
        const existing = await pb.collection('social_profiles').getList(1, 1, { filter: `user="${uid}"` });
        const saved = existing.items[0]
            ? await pb.collection('social_profiles').update(existing.items[0].id, data)
            : await pb.collection('social_profiles').create(data);
        this.profiles.set(uid, saved);
        return saved;
    }

    async refreshAll() {
        if (!this.userId) {
            this.renderSignedOut();
            return;
        }
        if (this.loadPromise) return this.loadPromise;
        this.loadPromise = this._loadEverything().finally(() => {
            this.loadPromise = null;
        });
        return this.loadPromise;
    }

    async _loadEverything() {
        const uid = this.userId;
        const [profiles, presence, follows, conversations, mutes, reads, pins, messages, blocks] = await Promise.all([
            pb.collection('social_profiles').getFullList({ sort: 'display_name,username' }),
            pb.collection('social_presence').getFullList({ sort: '-last_seen' }),
            pb.collection('social_follows').getFullList({ filter: `follower="${uid}" || following="${uid}"` }),
            pb.collection('social_conversations').getFullList({ sort: '-updated' }),
            pb.collection('social_mutes').getFullList({ filter: `user="${uid}"` }),
            pb.collection('social_reads').getFullList({ filter: `user="${uid}"` }),
            pb.collection('social_pins').getFullList({ filter: `user="${uid}"`, sort: '-created' }),
            pb.collection('social_messages').getFullList({ sort: 'created' }),
            pb
                .collection('social_blocks')
                .getFullList({ filter: `blocker="${uid}" || blocked="${uid}"` })
                .catch(() => []),
        ]);

        this.blocked = new Set();
        this.blockRecords = new Map();
        for (const block of blocks) {
            const other = block.blocker === uid ? block.blocked : block.blocker;
            if (other) this.blocked.add(other);
            if (block.blocker === uid) this.blockRecords.set(block.blocked, block.id);
        }

        this.profiles = new Map(
            profiles
                .filter((profile) => profile.user === uid || !this.blocked.has(profile.user))
                .map((profile) => [profile.user, profile])
        );
        if (!this.profiles.has(uid)) {
            await this.syncCurrentProfile().catch(() => {});
        }
        this.presence = new Map(
            presence.filter((item) => !this.blocked.has(item.user)).map((item) => [item.user, item])
        );
        this.following = new Set(
            follows.filter((f) => f.follower === uid && !this.blocked.has(f.following)).map((f) => f.following)
        );
        this.followers = new Set(
            follows.filter((f) => f.following === uid && !this.blocked.has(f.follower)).map((f) => f.follower)
        );
        this.conversations = new Map(
            conversations
                .filter((conversation) => {
                    if (conversation.type !== 'dm') return true;
                    const other = (conversation.members || []).find((member) => member !== uid);
                    return !this.blocked.has(other);
                })
                .map((conversation) => [conversation.id, conversation])
        );
        this.muteRecords = new Map(mutes.map((mute) => [mute.conversation, mute.id]));
        this.muted = new Set(this.muteRecords.keys());
        this.readState = new Map(reads.map((read) => [read.conversation, Date.parse(read.last_read || 0)]));
        this.pins = pins;
        this.messagesByConversation = new Map();
        for (const message of messages) {
            if (!message.conversation) continue;
            if (this.blocked.has(message.sender)) continue;
            if (!this.messagesByConversation.has(message.conversation)) {
                this.messagesByConversation.set(message.conversation, []);
            }
            this.messagesByConversation.get(message.conversation).push(message);
        }

        this.paint();
        this.refreshSidebarBadge();
    }

    paint() {
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        this.renderPresenceSummary();
        this.band?.render();
        if (this.feed) this.feed.refresh().catch(() => {});
        if (this.activeId) {
            this.renderThread();
            if (this.infoOpen) this.renderInfoPanel();
        }
    }

    /* ---------------------------------- tabs --------------------------------- */

    setTab(tab) {
        const next = tab === 'messages' ? 'messages' : 'feed';
        const page = document.getElementById('page-social');
        const isMessages = next === 'messages';
        const changing = page?.classList.contains('is-messages') !== isMessages;
        this.tab = next;
        const feedTab = document.getElementById('social-tab-feed');
        const messagesTab = document.getElementById('social-tab-messages');
        const feedView = document.getElementById('social-feed-view');
        const messagesView = document.getElementById('social-messages-view');
        // The page turns toward Messages and back toward the Feed.
        if (changing && page?.classList.contains('active')) {
            page.dataset.turn = isMessages ? 'forward' : 'back';
            pulse(isMessages ? messagesView : feedView, 'is-turning');
        }
        feedView.hidden = isMessages;
        messagesView.hidden = !isMessages;
        feedTab?.setAttribute('aria-selected', String(!isMessages));
        messagesTab?.setAttribute('aria-selected', String(isMessages));
        feedTab?.setAttribute('tabindex', isMessages ? '-1' : '0');
        messagesTab?.setAttribute('tabindex', isMessages ? '0' : '-1');
        page?.classList.toggle('is-messages', isMessages);
        this.syncTabsThumb(isMessages ? messagesTab : feedTab);
        if (isMessages) {
            this.renderRail(document.getElementById('social-conversation-search')?.value || '');
            if (this.activeId) this.scrollMessagesToBottom();
        } else if (this.feed) {
            this.feed.refresh().catch(() => {});
            this.band?.fadeEdges();
        }
        if (!this.activeId || !isMessages) history.replaceState({}, '', '/social');
    }

    /** The underline is a fixed 100px bar, so it slides and stretches on transform alone. */
    syncTabsThumb(activeTab) {
        const thumb = document.getElementById('social-tabs-thumb');
        if (!thumb || !activeTab) return;
        const place = () => {
            if (!activeTab.offsetWidth) return;
            thumb.style.transform = `translateX(${activeTab.offsetLeft}px) scaleX(${activeTab.offsetWidth / 100})`;
            thumb.classList.add('is-placed');
        };
        place();
        if (document.fonts?.ready) document.fonts.ready.then(place).catch(() => {});
    }

    /* ------------------------------- rail render ----------------------------- */

    conversationEntries(query = '') {
        const normalized = query.trim().toLowerCase();
        return (
            [...this.conversations.values()]
                .map((conversation) => {
                    const messages = this.messagesByConversation.get(conversation.id) || [];
                    const last = messages[messages.length - 1];
                    return { conversation, last, unread: this.unreadCount(conversation, messages) };
                })
                .filter((entry) =>
                    normalized
                        ? conversationTitle(entry.conversation, this.profiles, this.userId)
                              .toLowerCase()
                              .includes(normalized)
                        : true
                )
                // Threads with words in them first, newest first; empty ones wait at the end.
                .sort(
                    (a, b) =>
                        Number(Boolean(b.last)) - Number(Boolean(a.last)) ||
                        (Date.parse(b.last?.created || b.conversation.updated) || 0) -
                            (Date.parse(a.last?.created || a.conversation.updated) || 0)
                )
        );
    }

    renderRail(query = '') {
        this.renderDesk();
        const list = document.getElementById('social-conversation-list');
        if (!list) return;
        const previousActive = list.querySelector('.social-chat-row.is-active');
        const previousConversation = previousActive?.dataset.conversation || '';
        const previousTop = previousActive?.offsetTop ?? 0;
        const previousHeight = previousActive?.offsetHeight ?? 0;
        const normalized = query.trim().toLowerCase();
        const entries = this.conversationEntries(query);

        if (!entries.length) {
            patchKeyed(list, [
                {
                    key: normalized ? 'empty-search' : 'empty',
                    html: `<p class="social-rail-empty">${
                        normalized
                            ? 'No conversation matches that name.'
                            : 'No conversations yet. Once you and a friend follow each other, start one from the people below.'
                    }</p>`,
                },
            ]);
        } else {
            const { fresh } = patchKeyed(
                list,
                [
                    {
                        key: 'indicator',
                        html: '<span class="social-conversation-indicator" aria-hidden="true"></span>',
                    },
                    ...entries.map((entry) => ({
                        key: entry.conversation.id,
                        html: this.renderConversationRow(entry),
                    })),
                ],
                { animateNew: Boolean(list.dataset.ready) }
            );
            list.dataset.ready = '1';
            applyTints(list);
            fresh.forEach((row) => pulse(row.querySelector('.social-chat-unread'), 'is-popping'));
            const indicator = list.querySelector('.social-conversation-indicator');
            const nextActive = list.querySelector('.social-chat-row.is-active');
            if (indicator && nextActive) {
                indicator.style.height = `${nextActive.offsetHeight}px`;
                indicator.style.transform = `translateY(${nextActive.offsetTop}px)`;
                if (
                    previousConversation &&
                    previousConversation !== nextActive.dataset.conversation &&
                    !matchMedia('(prefers-reduced-motion: reduce)').matches
                ) {
                    indicator.animate(
                        [
                            { height: `${previousHeight}px`, transform: `translateY(${previousTop}px)` },
                            {
                                height: `${nextActive.offsetHeight}px`,
                                transform: `translateY(${nextActive.offsetTop}px)`,
                            },
                        ],
                        { duration: 260, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' }
                    );
                }
            }
        }
        this.renderPeople(query);
    }

    renderConversationRow({ conversation, last, unread }, { compact = false } = {}) {
        const isGroup = conversation.type === 'group';
        const active = !compact && conversation.id === this.activeId;
        const muted = this.muted.has(conversation.id);
        const title = conversationTitle(conversation, this.profiles, this.userId);
        const avatar = conversationAvatar(conversation, this.profiles, this.userId);
        const state = isGroup ? { online: false, playing: false } : this.presenceStateFor(conversation);
        const sleeve = this.conversationTint(conversation);
        const art = isGroup
            ? groupAvatarHTML(conversation, this.profiles)
            : `<img src="${escapeHtml(avatar)}" alt="" loading="lazy" />`;
        const mine = last && last.sender === this.userId;
        // With nothing new to read, a friend who is playing shows what they are playing.
        const preview =
            !unread && !isGroup && state.playing && state.track?.title
                ? `Listening to ${state.track.title}`
                : `${mine ? 'You: ' : ''}${previewFor(last)}`;
        const unreadLabel = unread > 99 ? '99+' : String(unread);
        return `<button class="social-chat-row${compact ? ' is-compact' : ''}${active ? ' is-active' : ''}${muted ? ' is-muted' : ''}${unread && !muted ? ' is-unread' : ''}" type="button" data-conversation="${escapeHtml(conversation.id)}"${active ? ' aria-current="true"' : ''}>
            <span class="social-chat-face${sleeve ? ' has-sleeve' : ''}">${sleeve ? `<span class="social-chat-sleeve" aria-hidden="true"><img src="${escapeHtml(sleeve)}" alt="" loading="lazy" /></span>` : ''}<span class="social-avatar-wrap${state.playing ? ' is-live' : ''}">${art}${isGroup ? '' : `<span class="social-presence-dot${state.online ? ' is-online' : ''}${state.playing ? ' is-listening' : ''}"></span>`}</span></span>
            <span class="social-chat-copy">
                <span class="social-chat-top"><strong>${escapeHtml(title)}</strong>${muted ? `<span class="social-chat-muted" title="Muted" aria-label="Muted">${icon.bellOff(13)}</span>` : ''}${unread && !muted ? `<span class="social-chat-unread" aria-label="${unreadLabel} unread">${unreadLabel}</span>` : ''}</span>
                <span class="social-chat-bottom"><small>${escapeHtml(preview)}</small>${last ? `<time datetime="${escapeHtml(last.created)}">${escapeHtml(formatListTime(last.created))}</time>` : ''}</span>
            </span>
        </button>`;
    }

    /** At wide sizes the feed keeps your latest conversations at hand beside the booklet. */
    renderDesk() {
        const desk = document.getElementById('social-desk');
        if (!desk) return;
        if (!this.userId) {
            desk.hidden = true;
            return;
        }
        desk.hidden = false;
        // The desk shows live correspondence; empty threads appear only when nothing else exists.
        const all = this.conversationEntries('');
        const spoken = all.filter((entry) => entry.last);
        const entries = (spoken.length ? spoken : all).slice(0, DESK_ROWS);
        let total = 0;
        for (const conversation of this.conversations.values()) {
            if (!this.muted.has(conversation.id)) total += this.unreadCount(conversation);
        }
        const head = `<header class="social-desk-head"><h2>Messages</h2>${total ? `<span class="social-desk-unread">${total > 99 ? '99+' : total} unread</span>` : ''}</header>`;
        const body = entries.length
            ? `<div class="social-desk-list">${entries.map((entry) => this.renderConversationRow(entry, { compact: true })).join('')}</div>`
            : '<p class="social-desk-empty">No conversations yet. Follow a friend back and say hi.</p>';
        const html = `${head}${body}<button class="social-desk-all" type="button" data-desk-all>All messages${icon.chevronRight(15)}</button>`;
        if (desk.innerHTML !== html) desk.innerHTML = html;
    }

    /** The cover a conversation wears: its last shared music, else what the contact plays. */
    conversationTint(conversation) {
        const messages = this.messagesByConversation.get(conversation.id) || [];
        for (let i = messages.length - 1; i >= 0; i--) {
            const image = parseJson(messages[i].payload)?.image;
            if (image) return image;
        }
        if (conversation.type === 'group') return '';
        const other = (conversation.members || []).find((member) => member !== this.userId);
        return parseJson(this.presence.get(other)?.track)?.image || '';
    }

    presenceStateFor(conversation) {
        const other = (conversation.members || []).find((member) => member !== this.userId);
        return presenceState(this.presence.get(other));
    }

    renderPeople(query = '') {
        const container = document.getElementById('social-people-list');
        const count = document.getElementById('social-people-count');
        const toolbar = document.getElementById('social-people-toolbar');
        if (!container) return;
        const hidePeople = this.conversations.size > 6;
        container.hidden = hidePeople;
        if (toolbar) toolbar.hidden = hidePeople;
        if (hidePeople) return;
        const normalized = query.trim().toLowerCase();
        const peopleAlreadyInChats = new Set();
        for (const conversation of this.conversations.values()) {
            if (conversation.type !== 'dm') continue;
            const other = (conversation.members || []).find((member) => member !== this.userId);
            if (other) peopleAlreadyInChats.add(other);
        }
        const others = [...this.profiles.values()].filter(
            (profile) => profile.user !== this.userId && !peopleAlreadyInChats.has(profile.user)
        );
        if (count) count.textContent = String(others.length);
        const filtered = others.filter((profile) =>
            `${profile.display_name || ''} ${profile.username || ''}`.toLowerCase().includes(normalized)
        );
        if (!filtered.length) {
            container.innerHTML = `<p class="social-rail-empty">${
                others.length
                    ? 'Nobody here matches that name.'
                    : this.profiles.size > 1
                      ? 'Everyone you already talk with is listed above.'
                      : 'Invite people to your instance to see them here.'
            }</p>`;
            return;
        }
        const sorted = filtered.sort((a, b) => {
            const aFollow = this.following.has(a.user) ? 0 : 1;
            const bFollow = this.following.has(b.user) ? 0 : 1;
            if (aFollow !== bFollow) return aFollow - bFollow;
            const aState = presenceState(this.presence.get(a.user));
            const bState = presenceState(this.presence.get(b.user));
            return (bState.online ? 1 : 0) - (aState.online ? 1 : 0);
        });
        const html = sorted
            .map((profile) => {
                const state = presenceState(this.presence.get(profile.user));
                const isFollowing = this.following.has(profile.user);
                const isFriend = this.canChatWith(profile.user);
                const status = state.track
                    ? `${state.playing ? 'Listening to' : 'Paused on'} ${state.track.title}`
                    : state.online
                      ? 'Online'
                      : 'Offline';
                const relation = isFriend ? 'Friends' : this.followers.has(profile.user) ? 'Follows you' : '';
                return `<div class="social-person${isFollowing ? ' is-followed' : ''}${isFriend ? ' is-friend' : ''}" data-person="${escapeHtml(profile.user)}">
                    <button class="social-person-main" type="button" data-open-person="${escapeHtml(profile.user)}" title="${escapeHtml(isFriend ? `Message ${displayName(profile)}` : `Open ${displayName(profile)}`)}">
                        <span class="social-avatar-wrap${state.playing ? ' is-live' : ''}"><img src="${escapeHtml(avatarFor(profile))}" alt="" loading="lazy" /><span class="social-presence-dot${state.online ? ' is-online' : ''}${state.playing ? ' is-listening' : ''}"></span></span>
                        <span class="social-person-copy">
                            <span class="social-person-name"><strong>${escapeHtml(displayName(profile))}</strong>${relation ? `<em>${relation}</em>` : ''}</span>
                            <small>${state.playing ? '<span class="social-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}${escapeHtml(status)}</small>
                        </span>
                    </button>
                    <button class="social-person-follow${isFollowing ? ' is-following' : ''}" type="button" data-follow-user="${escapeHtml(profile.user)}" aria-pressed="${isFollowing}" aria-label="${isFollowing ? 'Unfollow' : 'Follow'} ${escapeHtml(displayName(profile))}" title="${isFollowing ? 'Following' : 'Follow'}">
                        ${isFollowing ? icon.check(15) : icon.userPlus(15)}
                    </button>
                </div>`;
            })
            .join('');
        if (container.innerHTML !== html) container.innerHTML = html;
    }

    renderPresenceSummary() {
        const summary = document.getElementById('social-presence-summary');
        if (!summary) return;
        const states = [...this.profiles.values()].map((profile) => presenceState(this.presence.get(profile.user)));
        const listening = states.filter((state) => state.playing).length;
        const online = states.filter((state) => state.online).length;
        const label =
            states.length <= 1
                ? 'Just you here for now'
                : online
                  ? `${listening ? `${listening} listening, ` : ''}${online} online`
                  : 'Everyone is offline';
        const html = `${online ? '<span class="social-presence-pulse" aria-hidden="true"></span>' : ''}<span>${escapeHtml(label)}</span>`;
        if (summary.innerHTML !== html) summary.innerHTML = html;
    }

    /* ----------------------------- unread handling --------------------------- */

    unreadCount(conversation, messages = null) {
        const list = messages || this.messagesByConversation.get(conversation.id) || [];
        const lastRead = this.readState.get(conversation.id) || 0;
        let count = 0;
        for (const message of list) {
            if (message.sender === this.userId) continue;
            if (message.created && Date.parse(message.created) <= lastRead) continue;
            if (!lastRead && conversation.type === 'dm' && message.recipient === this.userId && message.read) continue;
            count += 1;
        }
        return count;
    }

    refreshSidebarBadge() {
        let total = 0;
        for (const conversation of this.conversations.values()) {
            if (this.muted.has(conversation.id)) continue;
            total += this.unreadCount(conversation);
        }
        const badge = document.getElementById('social-unread-badge');
        if (badge) {
            badge.textContent = total > 99 ? '99+' : String(total);
            badge.hidden = total === 0;
        }
        const tabBadge = document.getElementById('social-tab-unread');
        if (tabBadge) {
            tabBadge.textContent = total > 99 ? '99+' : String(total);
            tabBadge.hidden = total === 0;
        }
    }

    async markConversationRead(conversation) {
        const now = new Date().toISOString();
        this.readState.set(conversation.id, Date.parse(now));
        const existing = await pb
            .collection('social_reads')
            .getFirstListItem(`user="${this.userId}" && conversation="${conversation.id}"`)
            .catch(() => null);
        if (existing) {
            if (existing.last_read && Date.parse(existing.last_read) >= Date.parse(now)) return;
            await pb
                .collection('social_reads')
                .update(existing.id, { last_read: now })
                .catch(() => {});
        } else {
            await pb
                .collection('social_reads')
                .create({ user: this.userId, conversation: conversation.id, last_read: now })
                .catch(() => {});
        }
        if (conversation.type === 'dm') {
            const stale = (this.messagesByConversation.get(conversation.id) || []).filter(
                (message) => message.recipient === this.userId && !message.read
            );
            await Promise.all(
                stale.map((message) =>
                    pb
                        .collection('social_messages')
                        .update(message.id, { read: true })
                        .catch(() => {})
                )
            );
        }
        this.refreshSidebarBadge();
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
    }

    /* --------------------------- conversation actions ------------------------ */

    async ensureConversation(userId) {
        if (userId === this.userId) return null;
        const existing = [...this.conversations.values()].find(
            (conversation) =>
                conversation.type === 'dm' &&
                (conversation.members || []).length === 2 &&
                (conversation.members || []).includes(userId) &&
                (conversation.members || []).includes(this.userId)
        );
        if (existing) return existing.id;
        if (!this.canChatWith(userId)) {
            throw new Error('You need to follow each other before starting a conversation.');
        }
        const record = await pb.collection('social_conversations').create({
            type: 'dm',
            created_by: this.userId,
            members: [this.userId, userId],
        });
        this.conversations.set(record.id, record);
        return record.id;
    }

    async openConversation(conversationId) {
        const conversation = this.conversations.get(conversationId);
        if (!conversation) return;
        this.activeId = conversationId;
        document.getElementById('social-empty-state').hidden = true;
        document.getElementById('social-follow-gate').hidden = true;
        document.getElementById('social-thread').hidden = false;
        document.querySelector('.social-messages-view')?.classList.add('has-thread');
        this.setTab('messages');
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        this.renderThread();
        await this.loadConversationMessages(conversationId);
        this.renderThread();
        this.scrollMessagesToBottom();
        await this.markConversationRead(conversation);
        const other = (conversation.members || []).find((member) => member !== this.userId);
        const profile = this.profiles.get(other);
        history.replaceState(
            {},
            '',
            profile?.username ? `/social/@${encodeURIComponent(profile.username)}` : '/social'
        );
        if (this.pendingShare) {
            const payload = this.pendingShare;
            this.pendingShare = null;
            await this.sendToConversation(conversationId, { body: '', share: payload }).catch((error) =>
                showNotification(error.message, 'error')
            );
        }
    }

    async openConversationForUser(userId) {
        if (this.isBlocked(userId)) return;
        if (userId === this.userId) {
            const profile = this.profiles.get(userId);
            if (profile) window.location.assign(profileHref(profile));
            return;
        }
        try {
            const conversationId = await this.ensureConversation(userId);
            if (conversationId) await this.openConversation(conversationId);
        } catch (error) {
            const profile = this.profiles.get(userId);
            showNotification(error.message, 'error');
            if (profile) {
                void import('./router.js').then(({ navigate }) => navigate(profileHref(profile)));
            }
        }
    }

    closeConversation() {
        this.activeId = null;
        this.infoOpen = false;
        document.getElementById('social-thread').hidden = true;
        document.getElementById('social-empty-state').hidden = false;
        document.querySelector('.social-messages-view')?.classList.remove('has-thread');
        document.querySelector('.social-messages-view')?.classList.remove('has-info');
        const info = document.getElementById('social-info-panel');
        if (info) info.hidden = true;
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        history.replaceState({}, '', '/social');
    }

    canChatWith(userId) {
        return !this.isBlocked(userId) && isMutualFriend(this.following, this.followers, userId);
    }

    /* ------------------------------ thread render ---------------------------- */

    activeConversation() {
        return this.activeId ? this.conversations.get(this.activeId) : null;
    }

    renderThread() {
        const conversation = this.activeConversation();
        if (!conversation) return;
        const isGroup = conversation.type === 'group';
        const other = (conversation.members || []).find((member) => member !== this.userId);
        const otherProfile = this.profiles.get(other);
        const state = isGroup
            ? { online: false, playing: false, track: null }
            : presenceState(this.presence.get(other));

        const avatar = document.getElementById('social-thread-avatar');
        const name = document.getElementById('social-thread-name');
        const status = document.getElementById('social-thread-status');
        const dot = document.getElementById('social-thread-presence-dot');
        const personButton = document.getElementById('social-thread-person');
        const groupAvatar = document.getElementById('social-thread-group-avatar');
        if (isGroup) {
            if (avatar) avatar.hidden = true;
            if (groupAvatar) {
                groupAvatar.hidden = false;
                groupAvatar.innerHTML = groupAvatarHTML(conversation, this.profiles);
            }
            if (name) name.textContent = conversationTitle(conversation, this.profiles, this.userId);
            if (status) status.textContent = `${(conversation.members || []).length} members`;
            if (dot) dot.hidden = true;
            if (personButton) personButton.disabled = false;
        } else {
            if (avatar) avatar.hidden = false;
            if (groupAvatar) groupAvatar.hidden = true;
            if (avatar) avatar.src = avatarFor(otherProfile);
            if (name) name.textContent = displayName(otherProfile);
            if (status) {
                const text = state.track
                    ? `${state.playing ? 'Listening to' : 'Paused on'} ${state.track.title}`
                    : state.online
                      ? 'Online now'
                      : 'Offline';
                const html = `${state.playing ? '<span class="social-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}${escapeHtml(text)}`;
                if (status.innerHTML !== html) status.innerHTML = html;
            }
            if (dot) {
                dot.hidden = false;
                dot.classList.toggle('is-online', state.online);
                dot.classList.toggle('is-listening', state.playing);
            }
        }
        document.getElementById('social-thread-avatar-wrap')?.classList.toggle('is-live', Boolean(state.playing));
        // The thread is printed in the ink of the last record shared in it.
        const thread = document.getElementById('social-thread');
        const tint = document.getElementById('social-thread-tint');
        const tintSource = this.conversationTint(conversation);
        if (tint && thread) {
            if (!tintSource) {
                tint.removeAttribute('src');
                thread.style.removeProperty('--tint');
            } else if (tint.getAttribute('src') !== tintSource) {
                thread.style.removeProperty('--tint');
                tint.crossOrigin = 'anonymous';
                tint.onerror = () => {
                    if (tint.crossOrigin) {
                        tint.removeAttribute('crossorigin');
                        tint.src = tintSource;
                    }
                };
                tint.src = tintSource;
            }
            if (tintSource) coverColor(tint, (color) => thread.style.setProperty('--tint', color));
        }

        const muteButton = document.getElementById('social-thread-mute');
        if (muteButton) {
            const muted = this.muted.has(conversation.id);
            muteButton.innerHTML = muted ? icon.bellOff(18) : icon.bell(18);
            muteButton.title = muted ? 'Unmute' : 'Mute';
            muteButton.setAttribute('aria-pressed', String(muted));
        }

        const gate = document.getElementById('social-follow-gate');
        const composer = document.getElementById('social-composer');
        const needsGate = !isGroup && other && !this.canChatWith(other);
        if (gate) {
            gate.hidden = !needsGate;
            if (needsGate) {
                const avatar = document.getElementById('social-gate-avatar');
                if (avatar) avatar.src = avatarFor(otherProfile);
                const copy = document.getElementById('social-gate-copy');
                const target = handleFor(otherProfile) || displayName(otherProfile);
                const iFollow = this.following.has(other);
                const followsMe = this.followers.has(other);
                if (copy) {
                    copy.textContent = iFollow
                        ? `Waiting for ${target} to follow you back. Messages unlock when you are friends.`
                        : followsMe
                          ? `Follow ${target} back to become friends and start chatting.`
                          : `You both need to follow each other before you can message ${target}.`;
                }
                const button = document.getElementById('social-gate-follow');
                if (button) {
                    button.hidden = iFollow;
                    button.innerHTML = `${icon.userPlus(15)}<span>${followsMe ? 'Follow back' : 'Follow'}</span>`;
                    button.dataset.followUser = other || '';
                }
            }
        }
        if (composer) composer.hidden = Boolean(needsGate);
        document.getElementById('social-thread')?.classList.toggle('is-gated', Boolean(needsGate));

        this.renderMessages();
        if (this.infoOpen) this.renderInfoPanel();
    }

    async loadConversationMessages(conversationId) {
        const fresh = await pb.collection('social_messages').getFullList({
            filter: `conversation="${conversationId}"`,
            sort: 'created',
        });
        this.messagesByConversation.set(conversationId, fresh);
    }

    renderMessages() {
        const container = document.getElementById('social-messages');
        if (!container) return;
        const conversation = this.activeConversation();
        if (!conversation) return;
        const messages = this.messagesByConversation.get(conversation.id) || [];
        const sameThread = this.renderedThread === conversation.id;
        this.renderedThread = conversation.id;
        if (!messages.length) {
            patchKeyed(container, [
                {
                    key: 'new-thread',
                    html: `<div class="social-new-thread"><span class="social-empty-mark" aria-hidden="true"><span class="social-empty-sleeve"></span><span class="social-empty-sleeve"></span><span class="social-empty-sleeve"></span></span><strong>Start with a record</strong><span>Send a track or a snippet with the music button below. The last record shared here sets the ink of this conversation.</span></div>`,
                },
            ]);
            return;
        }
        const isGroup = conversation.type === 'group';
        const items = [];
        let lastDay = '';
        let previous = null;
        for (const message of messages) {
            const key = dayKey(message.created);
            if (key && key !== lastDay) {
                items.push({
                    key: `day:${key}`,
                    html: `<div class="social-day-spacer" role="separator" aria-label="${escapeHtml(formatDayLabel(message.created))}"><span>${escapeHtml(formatDayLabel(message.created))}</span></div>`,
                });
                lastDay = key;
                previous = null;
            }
            const own = message.sender === this.userId;
            const grouped =
                previous &&
                previous.sender === message.sender &&
                Date.parse(message.created) - Date.parse(previous.created) < GROUP_MESSAGE_GAP_MS &&
                dayKey(previous.created) === key;
            // The optimistic copy and the saved record share a key, so sending never re-enters.
            items.push({
                key: `m:${this.messageKey(message)}`,
                html: this.renderMessage(message, { own, grouped, isGroup }),
            });
            previous = message;
        }
        patchKeyed(container, items, { animateNew: sameThread, flip: false });
        container.querySelectorAll('.social-message-ticks.is-stamped').forEach((ticks) => {
            ticks.addEventListener('animationend', () => ticks.classList.remove('is-stamped'), { once: true });
        });
        applyTints(container);
        this.updateSnippetButtons();
    }

    renderMessage(message, { own, grouped }) {
        const payload = parseJson(message.payload);
        const kind = message.kind || 'text';
        const sender = this.profiles.get(message.sender);
        const authorRow =
            !own && !grouped
                ? `<span class="social-message-author"><a href="${escapeHtml(profileHref(sender))}">${escapeHtml(displayName(sender))}</a><time>${escapeHtml(formatClock(message.created))}</time></span>`
                : '';
        const avatar =
            !own && !grouped
                ? `<a class="social-message-avatar" href="${escapeHtml(profileHref(sender))}" aria-hidden="true" tabindex="-1"><img src="${escapeHtml(avatarFor(sender))}" alt="" loading="lazy" /></a>`
                : !own
                  ? '<span class="social-message-avatar" aria-hidden="true"></span>'
                  : '';

        let content = '';
        if (message.body) content += `<p>${escapeHtml(message.body)}</p>`;
        if (kind === 'image' && message.image) {
            const url = messageFileUrl(message, message.image, '800x0');
            const full = messageFileUrl(message, message.image);
            content += `<button class="social-message-image" type="button" data-lightbox="${escapeHtml(full)}"><img src="${escapeHtml(url)}" alt="${escapeHtml(message.body || 'Shared image')}" loading="lazy" /></button>`;
        }
        const isMusic = ['track', 'album', 'artist', 'userplaylist'].includes(kind) && payload;
        const isSnippet = kind === 'snippet' && payload?.snippet;
        if (isMusic) content += this.renderSleeveCard(payload);
        if (isSnippet) content += this.renderSnippetCard(payload);

        const ticks = own ? this.renderTicks(message) : '';
        const pinRecord = this.pins.find((pin) => pin.ref === message.id);
        const pinned = Boolean(pinRecord);
        const hasCard = Boolean(isMusic || isSnippet);
        const foot =
            own || grouped
                ? `<span class="social-message-foot"><time>${escapeHtml(formatClock(message.created))}</time>${ticks}</span>`
                : '';
        return `<div class="social-message-row${own ? ' is-own' : ''}${grouped ? ' is-grouped' : ''}${pinned ? ' is-pinned' : ''}" data-message-id="${escapeHtml(message.id)}">
            ${avatar}
            <div class="social-message-stack">
                ${authorRow}
                <div class="social-message-bubble${hasCard ? ' has-card' : ''}${kind === 'image' && !message.body ? ' is-image-only' : ''}">
                    ${content}
                    ${foot}
                </div>
            </div>
            <span class="social-message-pin${pinned ? ' is-pinned' : ''}">${message.id.startsWith('tmp') ? '' : `<button type="button" data-pin-message="${escapeHtml(message.id)}" title="${pinned ? 'Unpin' : 'Pin'}" aria-label="${pinned ? 'Unpin message' : 'Pin message'}" aria-pressed="${pinned}">${icon.pin(14)}</button>`}</span>
        </div>`;
    }

    /** A shared record inside a conversation: its sleeve, its credits, and a way to play it. */
    renderSleeveCard(payload) {
        const kind = payload.type || 'track';
        const title = payload.title || 'Shared music';
        const href = safeHref(payload.href, `/${kind}/${encodeURIComponent(payload.id || '')}`);
        const playable = ['track', 'album'].includes(kind) && payload.id;
        const art = payload.image
            ? `<img src="${escapeHtml(payload.image)}" alt="" loading="lazy" crossorigin="anonymous" data-tint ${COVER_ERROR} />`
            : `<span class="social-sleeve-placeholder">${icon.music(20)}</span>`;
        const byline = [KIND_LABEL[kind] || '', payload.subtitle || ''].filter(Boolean).join(', ');
        const ink = cachedCoverColor(payload.image);
        return `<div class="social-sleeve-card" data-tint-target${ink ? ` style="--tint:${escapeHtml(ink)}"` : ''}>
            <a class="social-sleeve-art" href="${escapeHtml(href)}" tabindex="-1" aria-hidden="true">${art}</a>
            <span class="social-sleeve-copy">
                <a class="social-sleeve-title" href="${escapeHtml(href)}">${escapeHtml(title)}</a>
                <small>${escapeHtml(byline)}</small>
            </span>
            ${
                playable
                    ? `<button class="social-sleeve-play" type="button" data-play-kind="${escapeHtml(kind)}" data-play-id="${escapeHtml(payload.id)}" aria-label="Play ${escapeHtml(title)}">${snippetPlayIcon()}</button>`
                    : `<a class="social-sleeve-open" href="${escapeHtml(href)}" aria-label="Open ${escapeHtml(title)}">${icon.open(16)}</a>`
            }
        </div>`;
    }

    messageKey(message) {
        return this.keyAlias.get(message.id) || message.id;
    }

    renderTicks(message) {
        const state = message.pending ? 'pending' : message.read ? 'read' : 'delivered';
        const key = this.messageKey(message);
        const previous = this.tickStates.get(key);
        this.tickStates.set(key, state);
        // A state that changes under the reader's eyes strikes onto the bubble like a stamp.
        const stamp = previous && previous !== state ? ' is-stamped' : '';
        if (state === 'pending') {
            return `<span class="social-message-ticks is-pending" title="Sending…">${icon.clock(13)}</span>`;
        }
        if (state === 'read') {
            return `<span class="social-message-ticks is-read${stamp}" title="Read">${icon.checkCheck(14)}</span>`;
        }
        return `<span class="social-message-ticks${stamp}" title="Delivered">${icon.checkCheck(14)}</span>`;
    }

    renderSnippetCard(payload) {
        const snippet = payload.snippet || {};
        const rawPeaks = Array.isArray(snippet.peaks) ? snippet.peaks : [];
        const maxBars = 56;
        const sampleSize = Math.max(1, Math.ceil(rawPeaks.length / maxBars));
        // Without stored peaks the excerpt draws as a flat line, never as invented bars.
        const peaks = rawPeaks.length
            ? Array.from({ length: Math.ceil(rawPeaks.length / sampleSize) }, (_, index) =>
                  Math.max(...rawPeaks.slice(index * sampleSize, (index + 1) * sampleSize))
              )
            : Array.from({ length: 40 }, () => 0);
        const duration = Number(snippet.duration) || 1;
        const selectionStart = Math.max(0, Math.min(100, ((Number(snippet.start) || 0) / duration) * 100));
        const selectionEnd = Math.max(
            selectionStart,
            Math.min(100, ((Number(snippet.end) || duration) / duration) * 100)
        );
        const bars = peaks
            .map((peak) => `<i style="height:${Math.max(12, Math.min(82, Math.round((peak || 0.08) * 72)))}%"></i>`)
            .join('');
        const playable = Boolean(payload.id);
        const cover = payload.image
            ? `<img src="${escapeHtml(payload.image)}" alt="" crossorigin="anonymous" data-tint ${COVER_ERROR} />`
            : icon.music(22);
        const from = formatDuration(snippet.start || 0);
        const to = formatDuration(snippet.end || 0);
        return `<div class="social-snippet" data-snippet-id="${escapeHtml(payload.id || '')}" data-tint-target>
            <span class="social-snippet-art" aria-hidden="true">${cover}<span class="social-snippet-live"><span class="social-eq"><i></i><i></i><i></i></span></span></span>
            <div class="social-snippet-content">
                <div class="social-snippet-copy">
                    <strong>${escapeHtml(payload.title || 'Snippet')}</strong>
                    <small>${escapeHtml(payload.subtitle || '')}</small>
                </div>
                <div class="social-snippet-deck">
                    ${playable ? `<button class="social-snippet-play" type="button" data-snippet-play="${escapeHtml(payload.id)}" data-snippet-start="${Number(snippet.start) || 0}" data-snippet-end="${Number(snippet.end) || 0}" aria-label="Play snippet">${snippetPlayIcon()}</button>` : ''}
                    <div class="social-snippet-wave-wrap" style="--selection-start:${selectionStart}%;--selection-end:${selectionEnd}%">
                        <div class="social-snippet-wave" aria-hidden="true">${bars}</div>
                        <div class="social-snippet-wave is-selected" aria-hidden="true">${bars}</div>
                        <span class="social-snippet-selection" role="img" aria-label="Excerpt from ${escapeHtml(from)} to ${escapeHtml(to)}"></span>
                    </div>
                </div>
                <span class="social-snippet-range"><span class="sr-only">Excerpt </span>${escapeHtml(from)} to ${escapeHtml(to)}</span>
            </div>
        </div>`;
    }

    scrollMessagesToBottom() {
        const container = document.getElementById('social-messages');
        if (!container) return;
        requestAnimationFrame(() => {
            container.scrollTop = container.scrollHeight;
        });
    }

    /* ------------------------------- composer -------------------------------- */

    async sendToConversation(conversationId, { body = '', share = null, image = null } = {}) {
        const conversation = this.conversations.get(conversationId);
        if (!conversation || !this.userId) return;
        const recipient =
            conversation.type === 'dm' ? (conversation.members || []).find((member) => member !== this.userId) : null;
        if (recipient && !this.canChatWith(recipient)) {
            throw new Error('You need to follow each other before sending messages.');
        }
        const text = String(body || '').trim();
        if (!text && !share && !image) return;
        const payload = share ? { ...share } : null;
        const kind = image ? 'image' : payload ? (payload.snippet ? 'snippet' : payload.type || 'track') : 'text';
        const tempId = `tmp-${++this.tempCounter}`;
        const data = {
            sender: this.userId,
            conversation: conversationId,
            kind,
            body: text,
            payload,
            read: false,
            client_nonce: tempId,
        };
        if (recipient) data.recipient = recipient;

        const temp = {
            id: tempId,
            client_nonce: tempId,
            sender: this.userId,
            conversation: conversationId,
            kind,
            body: text,
            payload,
            read: false,
            pending: true,
            created: new Date().toISOString(),
            recipient: data.recipient || '',
        };
        if (!this.messagesByConversation.has(conversationId)) this.messagesByConversation.set(conversationId, []);
        this.messagesByConversation.get(conversationId).push(temp);
        if (conversationId === this.activeId) {
            this.renderMessages();
            this.scrollMessagesToBottom();
        }
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');

        if (image) data.image = image;
        const record = await pb.collection('social_messages').create(data);
        this.keyAlias.set(record.id, tempId);
        const list = this.messagesByConversation.get(conversationId) || [];
        reconcileSentMessage(list, tempId, record);
        if (conversationId === this.activeId) {
            this.renderMessages();
            this.scrollMessagesToBottom();
        }
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        return record;
    }

    async submitComposer() {
        const conversation = this.activeConversation();
        const input = document.getElementById('social-message-input');
        if (!conversation || !input) return;
        const body = input.value.trim();
        const image = this.attachments[0] || null;
        if (!body && !image) return;
        input.value = '';
        input.style.height = 'auto';
        this.setAttachments([]);
        pulse(document.querySelector('#social-composer .social-send-button'), 'is-launching');
        try {
            await this.sendToConversation(conversation.id, { body, image });
        } catch (error) {
            showNotification(error.message, 'error');
        }
    }

    syncSendButton() {
        const button = document.querySelector('#social-composer .social-send-button');
        const ready = Boolean(document.getElementById('social-message-input')?.value.trim() || this.attachments.length);
        if (!button || button.disabled === !ready) return;
        button.disabled = !ready;
        if (ready) pulse(button, 'is-arming');
    }

    setAttachments(files) {
        this.attachments = files.slice(0, 1);
        this.syncSendButton();
        const strip = document.getElementById('social-attach-strip');
        if (!strip) return;
        if (!this.attachments.length) {
            strip.hidden = true;
            strip.innerHTML = '';
            return;
        }
        const file = this.attachments[0];
        strip.hidden = false;
        strip.innerHTML = `<div class="social-attach-chip"><img src="${URL.createObjectURL(file)}" alt="" /><span>Image ready</span>
            <button type="button" class="social-attach-remove" aria-label="Remove image">${icon.x(14)}</button></div>`;
        strip.querySelector('.social-attach-remove')?.addEventListener('click', () => this.setAttachments([]));
    }

    /* ------------------------------ info panel ------------------------------- */

    toggleInfoPanel(force = null) {
        const open = force === null ? !this.infoOpen : force;
        const panel = document.getElementById('social-info-panel');
        if (!panel || open === this.infoOpen) return;
        this.infoOpen = open;
        document.getElementById('social-thread-info')?.setAttribute('aria-pressed', String(open));
        const view = document.querySelector('.social-messages-view');
        if (open) {
            panel.classList.remove('is-closing');
            panel.hidden = false;
            view?.classList.add('has-info');
            this.renderInfoPanel();
            return;
        }
        const finish = () => {
            if (this.infoOpen) return;
            panel.hidden = true;
            panel.classList.remove('is-closing');
            view?.classList.remove('has-info');
        };
        if (reducedMotion() || panel.hidden) return finish();
        panel.classList.add('is-closing');
        panel.addEventListener('animationend', finish, { once: true });
    }

    renderInfoPanel() {
        const panel = document.getElementById('social-info-panel');
        const conversation = this.activeConversation();
        if (!panel || !conversation) return;
        const messages = this.messagesByConversation.get(conversation.id) || [];
        const isGroup = conversation.type === 'group';
        const other = (conversation.members || []).find((member) => member !== this.userId);
        const otherProfile = this.profiles.get(other);
        const sections = [];

        if (isGroup) {
            sections.push(this.renderGroupHeader(conversation));
            sections.push(this.renderMembers(conversation));
        } else {
            sections.push(this.renderMiniProfile(conversation, otherProfile));
            sections.push(this.renderCurrentlyListening(other));
        }
        sections.push(this.renderSharedTracks(messages));
        sections.push(this.renderSharedAlbums(messages));
        if (!isGroup) sections.push(this.renderMutual(other));
        sections.push(this.renderPinned(conversation));

        const html = `<button class="social-info-close" type="button" data-close-info aria-label="Close details">${icon.x(17)}</button>${sections.filter(Boolean).join('')}`;
        if (panel.innerHTML !== html) panel.innerHTML = html;
        applyTints(panel);
    }

    renderGroupHeader(conversation) {
        const isMuted = this.muted.has(conversation.id);
        return `<header class="social-info-hero">
            <label class="social-group-avatar-editor" title="Change group picture">
                ${groupAvatarHTML(conversation, this.profiles, 'large')}
                <span class="social-group-avatar-action">${icon.imagePlus(15)}</span>
                <input type="file" accept="image/*" data-group-avatar-input="${escapeHtml(conversation.id)}" hidden />
            </label>
            <strong>${escapeHtml(conversationTitle(conversation, this.profiles, this.userId))}</strong>
            <small>${(conversation.members || []).length} members</small>
            <div class="social-info-actions">
                <button type="button" data-toggle-mute="${escapeHtml(conversation.id)}">${isMuted ? icon.bell(15) : icon.bellOff(15)}<span>${isMuted ? 'Unmute' : 'Mute'}</span></button>
                <button type="button" data-leave-group="${escapeHtml(conversation.id)}">${icon.doorOpen(15)}<span>Leave</span></button>
            </div>
        </header>`;
    }

    renderMembers(conversation) {
        const rows = (conversation.members || [])
            .map((member) => this.profiles.get(member))
            .filter(Boolean)
            .map((profile) => {
                const state = presenceState(this.presence.get(profile.user));
                const status = state.track ? state.track.title : state.online ? 'Online' : 'Offline';
                return `<a class="social-info-member" href="${escapeHtml(profileHref(profile))}">
                    <span class="social-avatar-wrap"><img src="${escapeHtml(avatarFor(profile))}" alt="" loading="lazy" /><span class="social-presence-dot${state.online ? ' is-online' : ''}${state.playing ? ' is-listening' : ''}"></span></span>
                    <span class="social-info-member-copy"><strong>${escapeHtml(displayName(profile))}</strong><small>${escapeHtml(status)}</small></span>
                    ${state.playing ? `<span class="social-equalizer"><i></i><i></i><i></i></span>` : ''}
                </a>`;
            })
            .join('');
        return `<section class="social-info-section"><h3>Members</h3>${rows}</section>`;
    }

    renderMiniProfile(conversation, profile) {
        if (!profile) return '';
        const isFollowing = this.following.has(profile.user);
        const isMuted = this.muted.has(conversation.id);
        const about = profile.about || profile.status || '';
        return `<header class="social-info-hero">
            <img class="social-info-face" src="${escapeHtml(avatarFor(profile))}" alt="" />
            <strong>${escapeHtml(displayName(profile))}</strong>
            <small>${escapeHtml(handleFor(profile))}</small>
            ${about ? `<p class="social-info-about">${escapeHtml(about)}</p>` : ''}
            <div class="social-info-actions">
                <a href="${escapeHtml(profileHref(profile))}">${icon.user(15)}<span>Profile</span></a>
                <button type="button" data-toggle-mute="${escapeHtml(conversation.id)}">${isMuted ? icon.bell(15) : icon.bellOff(15)}<span>${isMuted ? 'Unmute' : 'Mute'}</span></button>
                <button type="button" data-toggle-follow="${escapeHtml(profile.user)}" class="${isFollowing ? 'is-following' : ''}">${isFollowing ? icon.check(15) : icon.userPlus(15)}<span>${isFollowing ? 'Following' : 'Follow'}</span></button>
                <button type="button" data-block-user="${escapeHtml(profile.user)}">${icon.x(15)}<span>Block</span></button>
            </div>
        </header>`;
    }

    renderCurrentlyListening(userId) {
        const state = presenceState(this.presence.get(userId));
        if (!state.track) return '';
        const track = state.track;
        return `<section class="social-info-section">
            <h3>${state.playing ? 'Listening now' : 'Paused on'}</h3>
            <div class="social-info-deck${state.playing ? ' is-live' : ''}" data-tint-target>
                <span class="social-info-disc" aria-hidden="true">${track.image ? `<img src="${escapeHtml(track.image)}" alt="" crossorigin="anonymous" data-tint ${COVER_ERROR} />` : icon.music(20)}</span>
                <div class="social-info-track-copy">
                    <a href="${escapeHtml(safeHref(track.href))}"><strong>${escapeHtml(track.title || '')}</strong></a>
                    <small>${state.playing ? '<span class="social-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}${escapeHtml(track.subtitle || '')}</small>
                </div>
                <button type="button" data-play-share="${escapeHtml(track.id || '')}" data-play-kind="track" aria-label="Play ${escapeHtml(track.title || 'this track')}" title="Play">${icon.play(15)}</button>
            </div>
        </section>`;
    }

    sharedFromMessages(messages, kind) {
        const seen = new Set();
        const out = [];
        for (let i = messages.length - 1; i >= 0 && out.length < 4; i--) {
            const message = messages[i];
            if ((message.kind || '') !== kind) continue;
            const payload = parseJson(message.payload);
            if (!payload?.id || seen.has(payload.id)) continue;
            seen.add(payload.id);
            out.push({ payload, created: message.created });
        }
        return out;
    }

    renderSharedTracks(messages) {
        const tracks = this.sharedFromMessages(messages, 'track');
        const rows = tracks
            .map(
                (
                    entry
                ) => `<li><button class="social-info-row is-shared-track" type="button" data-play-share="${escapeHtml(entry.payload.id)}" data-play-kind="track" aria-label="Play ${escapeHtml(entry.payload.title || 'track')}">
                <span class="social-info-art">
                    ${entry.payload.image ? `<img src="${escapeHtml(entry.payload.image)}" alt="" loading="lazy" />` : `<span class="social-info-art-placeholder" aria-hidden="true">${icon.music(14)}</span>`}
                    <span class="social-info-art-play" aria-hidden="true">${icon.play(13)}</span>
                </span>
                <span class="social-info-row-copy"><strong>${escapeHtml(entry.payload.title || '')}</strong><small>${escapeHtml(entry.payload.subtitle || '')}</small></span>
                <time class="social-info-when" datetime="${escapeHtml(entry.created || '')}">${escapeHtml(formatRelativeTime(entry.created))}</time>
            </button></li>`
            )
            .join('');
        return `<section class="social-info-section is-shared-tracks"><h3>Shared tracks</h3>${rows ? `<ol class="social-info-tracklist">${rows}</ol>` : '<p class="social-info-hint">Nothing shared yet. Send a track with the music button.</p>'}</section>`;
    }

    renderSharedAlbums(messages) {
        const albums = this.sharedFromMessages(messages, 'album');
        const sleeves = albums
            .map(
                (
                    entry
                ) => `<a class="social-info-sleeve" href="${escapeHtml(safeHref(entry.payload.href))}" title="${escapeHtml([entry.payload.title, entry.payload.subtitle].filter(Boolean).join(', '))}">
                <span class="social-info-sleeve-art">${entry.payload.image ? `<img src="${escapeHtml(entry.payload.image)}" alt="" loading="lazy" />` : icon.music(18)}</span>
                <span class="social-info-sleeve-title">${escapeHtml(entry.payload.title || '')}</span>
            </a>`
            )
            .join('');
        return `<section class="social-info-section is-shared-albums"><h3>Shared albums</h3>${sleeves ? `<div class="social-info-sleeves">${sleeves}</div>` : '<p class="social-info-hint">No albums shared yet.</p>'}</section>`;
    }

    renderMutual(other) {
        if (!other) return '';
        const otherProfile = this.profiles.get(other);
        const theirFollows = [...this.profiles.values()].filter(
            (profile) => profile.user !== this.userId && profile.user !== other && this.following.has(profile.user)
        );
        const mutualFriends = theirFollows.filter((profile) => this.followers.has(profile.user));
        const commonGroups = [...this.conversations.values()].filter(
            (entry) =>
                entry.type === 'group' &&
                (entry.members || []).includes(other) &&
                (entry.members || []).includes(this.userId)
        );
        if (!mutualFriends.length && !commonGroups.length && !theirFollows.length) return '';
        const friendFaces = (mutualFriends.length ? mutualFriends : theirFollows)
            .slice(0, 6)
            .map(
                (profile) =>
                    `<a class="social-info-mutual-person" href="${escapeHtml(profileHref(profile))}" title="View ${escapeHtml(displayName(profile))}"><img src="${escapeHtml(avatarFor(profile))}" alt="${escapeHtml(displayName(profile))}" loading="lazy" /></a>`
            )
            .join('');
        const groupRows = commonGroups
            .slice(0, 3)
            .map(
                (
                    entry
                ) => `<button class="social-info-row is-conversation" type="button" data-info-conversation="${escapeHtml(entry.id)}">${groupAvatarHTML(entry, this.profiles, 'small')}
                <span class="social-info-row-copy"><strong>${escapeHtml(conversationTitle(entry, this.profiles, this.userId))}</strong><small>${(entry.members || []).length} members</small></span>${icon.chevronRight(15)}</button>`
            )
            .join('');
        const label = mutualFriends.length
            ? `${mutualFriends.length} mutual friend${mutualFriends.length === 1 ? '' : 's'}`
            : `${otherProfile ? displayName(otherProfile) : 'They'} follows ${theirFollows.length} you know`;
        return `<section class="social-info-section"><h3>Mutuals &amp; groups</h3>
            <div class="social-info-mutual">${friendFaces}<span>${escapeHtml(label)}</span></div>
            ${groupRows}
        </section>`;
    }

    renderPinned(conversation) {
        const pins = this.pins.filter((pin) => parseJson(pin.payload)?.conversationId === conversation.id);
        if (!pins.length) {
            return `<section class="social-info-section"><h3>Pinned</h3><p class="social-info-hint">Point at a message and use its pin to keep it here.</p></section>`;
        }
        const rows = pins
            .map((pin) => {
                const payload = parseJson(pin.payload) || {};
                const preview =
                    payload.kind === 'snippet'
                        ? `Snippet: ${payload.title || ''}`
                        : payload.kind === 'image'
                          ? 'Photo'
                          : payload.body || payload.title || 'Pinned message';
                const meta = [payload.senderName || '', formatRelativeTime(payload.created)].filter(Boolean).join(', ');
                return `<div class="social-info-row is-pin">
                <span class="social-info-pin-icon" aria-hidden="true">${icon.pin(13)}</span>
                <span class="social-info-row-copy"><strong>${escapeHtml(String(preview).slice(0, 90))}</strong><small>${escapeHtml(meta)}</small></span>
                <button type="button" data-unpin="${escapeHtml(pin.id)}" aria-label="Unpin" title="Unpin">${icon.pinOff(14)}</button>
            </div>`;
            })
            .join('');
        return `<section class="social-info-section"><h3>Pinned</h3>${rows}</section>`;
    }

    async pinMessage(messageId) {
        const conversation = this.activeConversation();
        if (!conversation) return;
        const existing = this.pins.find((pin) => pin.ref === messageId);
        if (existing) {
            await this.unpin(existing.id);
            return;
        }
        const message = (this.messagesByConversation.get(conversation.id) || []).find(
            (entry) => entry.id === messageId
        );
        if (!message) return;
        const sender = this.profiles.get(message.sender);
        const payload = parseJson(message.payload) || {};
        await pb.collection('social_pins').create({
            user: this.userId,
            kind: 'message',
            ref: messageId,
            payload: {
                conversationId: conversation.id,
                kind: message.kind || 'text',
                body: message.body || '',
                title: payload.title || '',
                image: payload.image || '',
                senderName: displayName(sender),
                created: message.created,
            },
        });
        this.pins = await pb
            .collection('social_pins')
            .getFullList({ filter: `user="${this.userId}"`, sort: '-created' });
        showNotification('Pinned');
        this.renderMessages();
        pulse(document.querySelector(`[data-pin-message="${CSS.escape(messageId)}"]`), 'is-dropping');
        if (this.infoOpen) this.renderInfoPanel();
    }

    async unpin(pinId) {
        await pb
            .collection('social_pins')
            .delete(pinId)
            .catch(() => {});
        this.pins = this.pins.filter((pin) => pin.id !== pinId);
        this.renderMessages();
        if (this.infoOpen) this.renderInfoPanel();
    }

    /* -------------------------------- mutes ---------------------------------- */

    async toggleMute(conversationId) {
        const existing = this.muteRecords.get(conversationId);
        if (existing) {
            await pb
                .collection('social_mutes')
                .delete(existing)
                .catch(() => {});
            this.muteRecords.delete(conversationId);
            this.muted.delete(conversationId);
        } else {
            const record = await pb
                .collection('social_mutes')
                .create({ user: this.userId, conversation: conversationId });
            this.muteRecords.set(conversationId, record.id);
            this.muted.add(conversationId);
        }
        this.refreshSidebarBadge();
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        this.renderThread();
        if (this.infoOpen) this.renderInfoPanel();
        pulse(document.getElementById('social-thread-mute'), 'is-ringing');
        pulse(document.querySelector(`[data-toggle-mute="${CSS.escape(conversationId)}"]`), 'is-ringing');
    }

    /* -------------------------------- groups --------------------------------- */

    openGroupModal() {
        const existing = document.getElementById('social-group-modal');
        if (existing) existing.remove();
        const friends = [...this.profiles.values()].filter(
            (profile) => profile.user !== this.userId && this.canChatWith(profile.user)
        );
        const overlay = document.createElement('div');
        overlay.id = 'social-group-modal';
        overlay.className = 'social-group-modal';
        overlay.innerHTML = `<div class="social-group-modal-card" role="dialog" aria-modal="true" aria-label="New group">
            <header><strong>New group</strong>
                <button type="button" class="btn-icon" data-group-close data-dismiss="modal" aria-label="Close">${icon.x(18)}</button>
            </header>
            <label class="social-group-picture-picker">
                <span class="social-group-picture-preview" data-group-picture-preview>${icon.imagePlus(20)}</span>
                <span class="social-group-picture-copy"><strong class="social-group-picture-title">Group picture</strong><small class="social-group-picture-hint">Choose a square image or add one later</small></span>
                <span class="social-group-picture-choose">Choose</span>
                <input id="social-group-avatar" type="file" accept="image/*" hidden />
            </label>
            <input id="social-group-name" type="text" placeholder="Group name" maxlength="128" />
            <div class="social-group-people">
                ${
                    friends.length
                        ? friends
                              .map(
                                  (profile) => `<label class="social-group-person">
                    <input type="checkbox" value="${escapeHtml(profile.user)}" />
                    <img src="${escapeHtml(avatarFor(profile))}" alt="" />
                    <span>${escapeHtml(displayName(profile))}</span>
                </label>`
                              )
                              .join('')
                        : '<p class="social-group-hint">Groups are for friends: you and each person need to follow each other first.</p>'
                }
            </div>
            <button id="social-group-create" class="social-group-create" ${friends.length ? '' : 'disabled'}>Create group</button>
        </div>`;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', (event) => {
            if (event.target === overlay || event.target.closest('[data-group-close]')) this.closeGroupModal();
        });
        overlay.querySelector('#social-group-avatar')?.addEventListener('change', (event) => {
            const file = event.target.files?.[0];
            const preview = overlay.querySelector('[data-group-picture-preview]');
            if (!file || !preview) return;
            preview.innerHTML = `<img class="social-group-picture-image" src="${escapeHtml(URL.createObjectURL(file))}" alt="" />`;
        });
        overlay.querySelector('#social-group-create')?.addEventListener('click', () => {
            const name = overlay.querySelector('#social-group-name')?.value.trim();
            const members = [...overlay.querySelectorAll('.social-group-person input:checked')].map((box) => box.value);
            const avatar = overlay.querySelector('#social-group-avatar')?.files?.[0] || null;
            if (!name || !members.length) {
                showNotification('Pick a name and at least one person');
                return;
            }
            this.createGroup(name, members, avatar)
                .then(() => overlay.remove())
                .catch((error) => showNotification(error.message, 'error'));
        });
        overlay.querySelector('#social-group-name')?.focus();
    }

    /** Dismiss the new-group dialog and hand focus back to the button that opened it. */
    closeGroupModal() {
        const overlay = document.getElementById('social-group-modal');
        if (!overlay) return false;
        overlay.remove();
        document.getElementById('social-new-group')?.focus();
        return true;
    }

    async createGroup(name, memberIds, avatar = null) {
        const data = {
            type: 'group',
            name,
            created_by: this.userId,
            members: [this.userId, ...memberIds],
        };
        if (avatar) data.avatar = avatar;
        const record = await pb.collection('social_conversations').create(data);
        this.conversations.set(record.id, record);
        showNotification(`Group “${name}” created`);
        await this.openConversation(record.id);
    }

    async updateGroupAvatar(conversationId, file) {
        const conversation = this.conversations.get(conversationId);
        if (!conversation || conversation.type !== 'group' || !file) return;
        const record = await pb.collection('social_conversations').update(conversationId, { avatar: file });
        this.conversations.set(record.id, record);
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        this.renderThread();
        if (this.infoOpen) this.renderInfoPanel();
        showNotification('Group picture updated');
    }

    isBlocked(userId) {
        return Boolean(userId && this.blocked.has(userId));
    }

    async blockUser(userId) {
        if (!userId || userId === this.userId || this.blocked.has(userId)) return;
        await pb.collection('social_blocks').create({ blocker: this.userId, blocked: userId });
        if (this.activeConversation()?.type === 'dm') this.closeConversation();
        showNotification('Account blocked');
        await this.refreshAll();
        if (document.getElementById('page-profile')?.classList.contains('active')) {
            void import('./router.js').then(({ navigate }) => navigate('/social'));
        }
    }

    async leaveGroup(conversationId) {
        const conversation = this.conversations.get(conversationId);
        if (!conversation) return;
        const members = (conversation.members || []).filter((member) => member !== this.userId);
        if (!members.length) {
            await pb
                .collection('social_conversations')
                .delete(conversationId)
                .catch(() => {});
        } else {
            await pb.collection('social_conversations').update(conversationId, { members });
        }
        this.conversations.delete(conversationId);
        if (this.activeId === conversationId) this.closeConversation();
        showNotification('You left the group');
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
    }

    /* -------------------------------- follows -------------------------------- */

    async toggleFollow(userId) {
        if (!userId || userId === this.userId) return;
        if (this.following.has(userId)) {
            const record = await pb
                .collection('social_follows')
                .getFirstListItem(`follower="${this.userId}" && following="${userId}"`)
                .catch(() => null);
            if (record)
                await pb
                    .collection('social_follows')
                    .delete(record.id)
                    .catch(() => {});
            this.following.delete(userId);
            showNotification('Unfollowed');
        } else {
            await pb.collection('social_follows').create({ follower: this.userId, following: userId });
            this.following.add(userId);
            showNotification('Following');
        }
        this.renderRail(document.getElementById('social-conversation-search')?.value || '');
        this.renderThread();
        if (this.infoOpen) this.renderInfoPanel();
        this.band?.render();
        const selector = ['data-band-follow', 'data-toggle-follow', 'data-follow-user']
            .map((attribute) => `[${attribute}="${CSS.escape(userId)}"]`)
            .join(',');
        document.querySelectorAll(selector).forEach((button) => pulse(button, 'is-stamping'));
        document.dispatchEvent(new CustomEvent('monochrome-follow-changed', { detail: { userId } }));
    }

    /* ------------------------------- snippets -------------------------------- */

    async playSnippet(trackId, start, end) {
        try {
            const current = this.activeSnippet;
            const activeElement = this.player?.activeElement;
            if (current?.trackId === trackId && activeElement && !activeElement.paused) {
                this.stopSnippetPlayback();
                return;
            }
            this.stopSnippetPlayback();
            const meta = await this.api.getTrackMetadata(trackId);
            if (!meta || !this.player) throw new Error('Track unavailable');
            await this.player.setQueue([meta], 0, false, {
                kind: 'single',
                id: String(trackId),
                label: meta.title || 'Shared snippet',
                href: `/track/${trackId}`,
            });
            this.player.enableAutoplay();
            await this.player.playTrackFromQueue(Math.max(0, start));
            const element = this.player.activeElement;
            if (!element) return;
            const stopAtEnd = () => {
                if (Number(end) > Number(start) && element.currentTime >= Number(end)) this.stopSnippetPlayback();
            };
            const reflectStopped = () => this.clearSnippetPlayback(element);
            element.addEventListener('timeupdate', stopAtEnd);
            element.addEventListener('pause', reflectStopped, { once: true });
            element.addEventListener('ended', reflectStopped, { once: true });
            this.activeSnippet = { trackId, element, stopAtEnd, reflectStopped };
            this.updateSnippetButtons();
        } catch (error) {
            console.warn('[Social] Snippet playback failed:', error);
            this.stopSnippetPlayback(false);
            playSharedItem('track', trackId);
        }
    }

    /** Start a library track at `start` seconds through the global player. */
    async playTrackAt(trackId, start = 0) {
        try {
            const meta = await this.api.getTrackMetadata(trackId);
            if (!meta || !this.player) throw new Error('Track unavailable');
            this.stopSnippetPlayback();
            await this.player.setQueue([meta], 0, false, {
                kind: 'single',
                id: String(trackId),
                label: meta.title || 'Shared track',
                href: `/track/${trackId}`,
            });
            this.player.enableAutoplay();
            await this.player.playTrackFromQueue(Math.max(0, Number(start) || 0));
        } catch (error) {
            console.warn('[Social] Playback failed:', error);
            playSharedItem('track', trackId);
        }
    }

    clearSnippetPlayback(element = null) {
        const active = this.activeSnippet;
        if (!active || (element && active.element !== element)) return;
        active.element.removeEventListener('timeupdate', active.stopAtEnd);
        active.element.removeEventListener('pause', active.reflectStopped);
        active.element.removeEventListener('ended', active.reflectStopped);
        this.activeSnippet = null;
        this.updateSnippetButtons();
    }

    stopSnippetPlayback(pause = true) {
        const active = this.activeSnippet;
        if (!active) return;
        this.clearSnippetPlayback();
        if (pause && !active.element.paused) active.element.pause();
    }

    updateSnippetButtons() {
        document.querySelectorAll('[data-snippet-play]').forEach((button) => {
            const playing = this.activeSnippet?.trackId === button.dataset.snippetPlay;
            if (button.classList.contains('is-playing') === playing && button.innerHTML) return;
            button.classList.toggle('is-playing', playing);
            button.closest('.social-snippet')?.classList.toggle('is-playing', playing);
            button.setAttribute('aria-label', playing ? 'Pause snippet' : 'Play snippet');
            button.innerHTML = snippetPlayIcon(playing);
        });
    }

    playSnippetAware(element) {
        const kind = element.dataset.playKind;
        const id = element.dataset.playId;
        if (!kind || !id) return;
        const start = element.dataset.snippetStart;
        const end = element.dataset.snippetEnd;
        if (start !== undefined && end !== undefined && kind === 'track') {
            this.playSnippet(id, Number(start) || 0, Number(end) || 0).catch(console.error);
            return;
        }
        this.stopSnippetPlayback();
        playSharedItem(kind, id);
    }

    /* ------------------------------- lightbox -------------------------------- */

    openLightbox(src) {
        let box = document.getElementById('social-lightbox');
        if (!box) {
            box = document.createElement('div');
            box.id = 'social-lightbox';
            box.className = 'social-lightbox';
            box.innerHTML = `<img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" /><button type="button" class="social-lightbox-close" aria-label="Close">${icon.x(20)}</button>`;
            document.body.appendChild(box);
            box.addEventListener('click', (event) => {
                if (event.target === box || event.target.closest('.social-lightbox-close'))
                    box.classList.remove('is-open');
            });
            window.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') box.classList.remove('is-open');
            });
        }
        box.querySelector('img').src = src;
        box.classList.add('is-open');
    }

    handleSocialEscape() {
        if (shareSheet.opened || document.getElementById('social-lightbox')?.classList.contains('is-open'))
            return false;
        if (this.infoOpen) {
            this.toggleInfoPanel(false);
            return true;
        }
        return false;
    }

    /* -------------------------------- sharing -------------------------------- */

    openShareSheet({
        payload = null,
        kind = 'track',
        item = null,
        preselectUser = null,
        preselectConversation = null,
    } = {}) {
        const share = payload || (item ? sharePayload(kind, item) : null);
        shareSheet.open({
            payload: share,
            item: share ? item : null,
            kind,
            preselectUser,
            preselectConversation,
        });
    }

    prepareShare(kind, item) {
        this.pendingShare = null;
        this.openShareSheet({ kind, item });
    }

    async shareRecipients() {
        const out = [];
        for (const profile of this.profiles.values()) {
            if (profile.user === this.userId || !this.canChatWith(profile.user)) continue;
            out.push({
                key: `user:${profile.user}`,
                type: 'user',
                id: profile.user,
                name: displayName(profile),
                meta: handleFor(profile),
                image: avatarFor(profile),
            });
        }
        for (const conversation of this.conversations.values()) {
            if (conversation.type !== 'group') continue;
            out.push({
                key: `conversation:${conversation.id}`,
                type: 'conversation',
                id: conversation.id,
                name: conversationTitle(conversation, this.profiles, this.userId),
                meta: `${(conversation.members || []).length} members`,
                image: conversationAvatar(conversation, this.profiles, this.userId),
            });
        }
        return out;
    }

    /* -------------------------------- presence ------------------------------- */

    attachPlayerPresence() {
        if (!this.player || this.player.__socialPresenceAttached) return;
        this.player.__socialPresenceAttached = true;
        // What you hear changes the page too: the tracklist row you play, the friend you joined.
        const reflect = () => {
            if (!document.getElementById('page-social')?.classList.contains('active')) return;
            this.feed?.markNowPlaying();
            this.band?.render();
        };
        for (const element of [...this.player.getAudioElements(), this.player.video].filter(Boolean)) {
            element.addEventListener('play', () => {
                this.publishPresence().catch(console.error);
                reflect();
            });
            element.addEventListener('pause', () => {
                this.publishPresence().catch(console.error);
                reflect();
            });
            element.addEventListener('ended', () => this.publishPresence(null).catch(console.error));
            element.addEventListener('timeupdate', () => {
                if (Date.now() - this.lastPresenceProgress < PRESENCE_PROGRESS_MS) return;
                this.lastPresenceProgress = Date.now();
                this.publishPresence().catch(console.error);
            });
        }
    }

    startHeartbeat() {
        clearInterval(this.heartbeat);
        this.heartbeat = setInterval(() => this.publishPresence().catch(console.error), PRESENCE_HEARTBEAT_MS);
        this.publishPresence().catch(console.error);
    }

    startPolling() {
        clearInterval(this.poller);
        this.poller = setInterval(() => this.pollSocialState().catch(console.error), SOCIAL_POLL_MS);
    }

    startClock() {
        clearInterval(this.clockTimer);
        this.clockTimer = setInterval(() => {
            if (document.getElementById('page-social')?.classList.contains('active')) {
                this.renderRail(document.getElementById('social-conversation-search')?.value || '');
            }
        }, 30_000);
    }

    async pollSocialState() {
        if (!this.userId || this.realtimeEnabled) return;
        await this.refreshAll();
        if (this.activeId) await this.loadConversationMessages(this.activeId).catch(() => {});
        this.renderThread();
        const profilePage = document.getElementById('page-profile');
        const username = document.getElementById('profile-username')?.textContent?.replace(/^@/, '');
        if (profilePage?.classList.contains('active') && username) {
            await this.renderProfilePresence(username).catch(console.error);
        }
    }

    async publishPresence(forcedTrack = undefined) {
        const uid = this.userId;
        if (!uid) return;
        const track = forcedTrack === undefined ? this.player?.currentTrack : forcedTrack;
        const element = this.player?.activeElement;
        const payload = track ? sharePayload('track', track) : null;
        const data = {
            user: uid,
            track: payload,
            is_playing: Boolean(track && element && !element.paused),
            position: Number(element?.currentTime || 0),
            last_seen: new Date().toISOString(),
        };
        const existing = await pb.collection('social_presence').getList(1, 1, { filter: `user="${uid}"` });
        if (existing.items[0]) await pb.collection('social_presence').update(existing.items[0].id, data);
        else await pb.collection('social_presence').create(data);
    }

    async subscribeRealtime() {
        this.unsubscribe.forEach((callback) => callback());
        this.unsubscribe = [];
        const subscriptions = [];

        const unsubscribeMessages = await pb.collection('social_messages').subscribe('*', async (event) => {
            const record = event.record;
            if (this.isBlocked(record.sender)) return;
            const conversationId = record.conversation;
            if (!conversationId || !this.conversations.has(conversationId)) return;
            const list = this.messagesByConversation.get(conversationId) || [];
            const index = list.findIndex((message) => message.id === record.id);
            const pendingIndex = record.client_nonce
                ? list.findIndex((message) => message.id === record.client_nonce)
                : -1;
            if (event.action === 'delete') {
                if (index >= 0) list.splice(index, 1);
            } else if (index >= 0) list[index] = record;
            else if (pendingIndex >= 0) {
                this.keyAlias.set(record.id, record.client_nonce);
                list.splice(pendingIndex, 1, record);
            } else list.push(record);
            list.sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
            if (conversationId === this.activeId) {
                this.renderMessages();
                this.scrollMessagesToBottom();
                if (record.recipient === this.userId && !record.read && event.action === 'create') {
                    pb.collection('social_messages')
                        .update(record.id, { read: true })
                        .catch(() => {});
                }
            }
            this.renderRail(document.getElementById('social-conversation-search')?.value || '');
            this.refreshSidebarBadge();
        });
        subscriptions.push(unsubscribeMessages);

        for (const collection of [
            'social_conversations',
            'social_profiles',
            'social_presence',
            'social_follows',
            'social_blocks',
        ]) {
            const unsubscribe = await pb.collection(collection).subscribe('*', async () => {
                await this.refreshAll();
            });
            subscriptions.push(unsubscribe);
        }

        let feedThrottle = 0;
        for (const collection of ['social_posts', 'social_post_likes', 'social_post_comments']) {
            const unsubscribe = await pb.collection(collection).subscribe('*', async () => {
                const now = Date.now();
                if (now - feedThrottle < 1200) return;
                feedThrottle = now;
                if (this.feed) this.feed.refresh().catch(() => {});
            });
            subscriptions.push(unsubscribe);
        }

        this.unsubscribe = subscriptions;
        this.realtimeEnabled = true;
    }

    /* ----------------------------- profile page ------------------------------ */

    async renderProfilePresence(username) {
        const container = document.getElementById('profile-now-playing');
        if (!container) return;
        container.style.display = 'none';
        const profile = await pb
            .collection('social_profiles')
            .getFirstListItem(`username="${String(username).replaceAll('"', '\\"')}"`)
            .catch(() => null);
        if (!profile) return;
        if (this.isBlocked(profile.user)) return;
        const presence = await pb
            .collection('social_presence')
            .getFirstListItem(`user="${profile.user}"`)
            .catch(() => null);
        const state = presenceState(presence);
        if (!state.track) return;
        container.innerHTML = `<span class="social-equalizer"><i></i><i></i><i></i></span><span><em>${state.playing ? 'LISTENING NOW' : 'PAUSED'}</em><strong>${escapeHtml(state.track.title)}</strong><small>${escapeHtml(state.track.subtitle || '')}</small></span><a href="${escapeHtml(safeHref(state.track.href))}">Open</a>`;
        container.style.display = 'flex';
    }

    async renderProfileSocial(username) {
        const button = document.getElementById('profile-follow-btn');
        const stats = document.getElementById('profile-social-stats');
        const messageButton = document.getElementById('profile-message-btn');
        const blockButton = document.getElementById('profile-block-btn');
        if (!button) return;
        const profile = await pb
            .collection('social_profiles')
            .getFirstListItem(`username="${String(username).replaceAll('"', '\\"')}"`)
            .catch(() => null);
        button.dataset.followUser = '';
        button.style.display = 'none';
        if (blockButton) {
            blockButton.dataset.blockUser = '';
            blockButton.style.display = 'none';
        }
        if (stats) stats.style.display = 'none';
        if (!profile || profile.user === this.userId || this.isBlocked(profile.user)) return;

        const [followers, following] = await Promise.all([
            pb.collection('social_follows').getList(1, 1, { filter: `following="${profile.user}"` }),
            pb.collection('social_follows').getList(1, 1, { filter: `follower="${profile.user}"` }),
        ]);
        const isFollowing = this.following.has(profile.user);
        button.dataset.followUser = profile.user;
        button.innerHTML = isFollowing
            ? `${icon.check(15)}<span>Following</span>`
            : `${icon.userPlus(15)}<span>Follow</span>`;
        button.classList.toggle('is-following', isFollowing);
        button.style.display = 'inline-flex';
        if (blockButton) {
            blockButton.dataset.blockUser = profile.user;
            blockButton.style.display = 'inline-flex';
        }
        if (stats) {
            stats.textContent = `${followers.totalItems} followers · ${following.totalItems} following`;
            stats.style.display = 'block';
        }
        if (messageButton) messageButton.style.display = this.canChatWith(profile.user) ? '' : 'none';
    }

    /* ------------------------------ page render ------------------------------ */

    async renderPage(username = '') {
        document.querySelectorAll('.page').forEach((page) => page.classList.remove('active'));
        document.getElementById('page-social')?.classList.add('active');
        if (!this.userId) {
            this.renderSignedOut();
            return;
        }
        await this.refreshAll();
        const composer = document.getElementById('social-post-composer');
        if (composer) composer.hidden = false;
        const me = this.me;
        const composerAvatar = document.getElementById('social-composer-avatar');
        if (composerAvatar && me) composerAvatar.src = avatarFor(me);
        if (username) {
            const clean = decodeURIComponent(username).replace(/^@/, '').toLowerCase();
            const profile = [...this.profiles.values()].find((item) => item.username?.toLowerCase() === clean);
            if (profile) {
                await this.openConversationForUser(profile.user);
                return;
            }
        }
        this.setTab(this.tab);
        if (this.activeId) {
            document.getElementById('social-empty-state').hidden = true;
            document.getElementById('social-thread').hidden = false;
            this.renderThread();
        }
    }

    renderSignedOut() {
        const feed = document.getElementById('social-feed');
        const list = document.getElementById('social-conversation-list');
        if (list) {
            list.innerHTML = `<div class="social-rail-empty"><strong>Sign in to use Social</strong><span>Conversations on this instance are private to signed-in members.</span></div>`;
        }
        if (feed) {
            feed.innerHTML = `<div class="social-feed-empty"><strong>Sign in to join in</strong><span>The feed and conversations are for members of this instance.</span></div>`;
        }
        const composer = document.getElementById('social-post-composer');
        if (composer) composer.hidden = true;
        const count = document.getElementById('social-people-count');
        if (count) count.textContent = '0';
        const band = document.getElementById('social-band');
        if (band) band.hidden = true;
        const desk = document.getElementById('social-desk');
        if (desk) desk.hidden = true;
    }

    /* --------------------------------- bind ---------------------------------- */

    bindUI() {
        this.bound = true;
        document.getElementById('social-tabs')?.addEventListener('click', (event) => {
            const tab = event.target.closest('.social-tab');
            if (tab) this.setTab(tab.id === 'social-tab-messages' ? 'messages' : 'feed');
        });
        // Arrow keys move between the two tabs, as a tablist should.
        document.getElementById('social-tabs')?.addEventListener('keydown', (event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            // Two tabs that wrap: either arrow moves to the tab that does not have focus.
            const focused = event.target.closest('.social-tab')?.id === 'social-tab-messages' ? 'messages' : 'feed';
            const next =
                event.key === 'Home'
                    ? 'feed'
                    : event.key === 'End'
                      ? 'messages'
                      : focused === 'feed'
                        ? 'messages'
                        : 'feed';
            this.setTab(next);
            document.getElementById(next === 'messages' ? 'social-tab-messages' : 'social-tab-feed')?.focus();
        });
        document.getElementById('social-desk')?.addEventListener('click', (event) => {
            const row = event.target.closest('[data-conversation]');
            if (row) {
                this.openConversation(row.dataset.conversation).catch(console.error);
                return;
            }
            if (event.target.closest('[data-desk-all]')) {
                this.setTab('messages');
                document.getElementById('social-tab-messages')?.focus({ preventScroll: true });
            }
        });
        document.getElementById('social-conversation-search')?.addEventListener('input', (event) => {
            this.renderRail(event.target.value);
        });
        document.getElementById('social-new-group')?.addEventListener('click', () => this.openGroupModal());

        document.getElementById('social-conversation-list')?.addEventListener('click', (event) => {
            const row = event.target.closest('[data-conversation]');
            if (row) this.openConversation(row.dataset.conversation).catch(console.error);
        });

        document.getElementById('social-people-list')?.addEventListener('click', (event) => {
            const follow = event.target.closest('[data-follow-user]');
            if (follow) {
                event.stopPropagation();
                this.toggleFollow(follow.dataset.followUser).catch(console.error);
                return;
            }
            const person = event.target.closest('[data-open-person]');
            if (person) this.openConversationForUser(person.dataset.openPerson).catch(console.error);
        });

        document.getElementById('social-thread-back')?.addEventListener('click', () => this.closeConversation());
        document.getElementById('social-thread-person')?.addEventListener('click', () => this.toggleInfoPanel());
        document.getElementById('social-thread-info')?.addEventListener('click', () => this.toggleInfoPanel());
        document.getElementById('social-thread-mute')?.addEventListener('click', () => {
            const conversation = this.activeConversation();
            if (conversation) this.toggleMute(conversation.id).catch(console.error);
        });
        document.getElementById('social-gate-follow')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-follow-user]');
            if (button) this.toggleFollow(button.dataset.followUser).catch(console.error);
        });

        document.getElementById('social-messages')?.addEventListener('click', (event) => {
            const snippet = event.target.closest('[data-snippet-play]');
            if (snippet) {
                this.playSnippet(
                    snippet.dataset.snippetPlay,
                    Number(snippet.dataset.snippetStart) || 0,
                    Number(snippet.dataset.snippetEnd) || 0
                ).catch(console.error);
                return;
            }
            const lightbox = event.target.closest('[data-lightbox]');
            if (lightbox) {
                this.openLightbox(lightbox.dataset.lightbox);
                return;
            }
            const pin = event.target.closest('[data-pin-message]');
            if (pin) {
                this.pinMessage(pin.dataset.pinMessage).catch(console.error);
                return;
            }
            const play = event.target.closest('[data-play-kind][data-play-id]');
            if (play) {
                event.preventDefault();
                pulse(play, 'is-pressed');
                this.playSnippetAware(play);
            }
        });

        document.getElementById('social-info-panel')?.addEventListener('click', (event) => {
            if (event.target.closest('[data-close-info]')) {
                this.toggleInfoPanel(false);
                return;
            }
            const mute = event.target.closest('[data-toggle-mute]');
            if (mute) {
                this.toggleMute(mute.dataset.toggleMute).catch(console.error);
                return;
            }
            const leave = event.target.closest('[data-leave-group]');
            if (leave) {
                leave.disabled = true;
                this.leaveGroup(leave.dataset.leaveGroup).catch((error) => {
                    leave.disabled = false;
                    showNotification(error?.message || 'Could not leave the group', 'error');
                });
                return;
            }
            const follow = event.target.closest('[data-toggle-follow]');
            if (follow) {
                this.toggleFollow(follow.dataset.toggleFollow).catch(console.error);
                return;
            }
            const block = event.target.closest('[data-block-user]');
            if (block) {
                block.disabled = true;
                // The account is struck through before it disappears, so the cut reads as deliberate.
                pulse(block.closest('.social-info-hero'), 'is-struck');
                setTimeout(
                    () =>
                        this.blockUser(block.dataset.blockUser).catch((error) => {
                            block.disabled = false;
                            showNotification(error?.message || 'Could not block this account', 'error');
                        }),
                    reducedMotion() ? 0 : 460
                );
                return;
            }
            const unpin = event.target.closest('[data-unpin]');
            if (unpin) {
                this.unpin(unpin.dataset.unpin).catch(console.error);
                return;
            }
            const play = event.target.closest('[data-play-share]');
            if (play) {
                playSharedItem(play.dataset.playKind || 'track', play.dataset.playShare);
                return;
            }
            const conversation = event.target.closest('[data-info-conversation]');
            if (conversation) {
                this.toggleInfoPanel(false);
                this.openConversation(conversation.dataset.infoConversation).catch(console.error);
                return;
            }
        });
        document.getElementById('social-info-panel')?.addEventListener('change', (event) => {
            const input = event.target.closest('[data-group-avatar-input]');
            const file = input?.files?.[0];
            if (input && file) {
                this.updateGroupAvatar(input.dataset.groupAvatarInput, file).catch((error) =>
                    showNotification(error.message, 'error')
                );
                return;
            }
        });

        const composer = document.getElementById('social-composer');
        composer?.addEventListener('submit', (event) => {
            event.preventDefault();
            this.submitComposer().catch(console.error);
        });
        const input = document.getElementById('social-message-input');
        input?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                composer?.requestSubmit();
            }
        });
        input?.addEventListener('paste', (event) => {
            const file = [...(event.clipboardData?.files || [])].find((entry) => entry.type.startsWith('image/'));
            if (file) {
                event.preventDefault();
                this.setAttachments([file]);
            }
        });
        input?.addEventListener('input', () => {
            input.style.height = 'auto';
            input.style.height = `${Math.min(140, input.scrollHeight)}px`;
            this.syncSendButton();
        });
        document.getElementById('social-attach-image')?.addEventListener('click', () => {
            document.getElementById('social-image-input')?.click();
        });
        document.getElementById('social-image-input')?.addEventListener('change', (event) => {
            const file = event.target.files?.[0];
            if (file) this.setAttachments([file]);
            event.target.value = '';
        });
        document.getElementById('social-share-toggle')?.addEventListener('click', () => {
            const conversation = this.activeConversation();
            this.openShareSheet({ preselectConversation: conversation?.id || null });
        });

        document.addEventListener('monochrome-follow-changed', () => {
            const button = document.getElementById('profile-follow-btn');
            if (button?.dataset.followUser && document.getElementById('page-profile')?.classList.contains('active')) {
                const username = document.getElementById('profile-username')?.textContent?.replace(/^@/, '');
                if (username) this.renderProfileSocial(username).catch(console.error);
            }
        });
        window.addEventListener('resize', () => {
            const activeTab = document.getElementById(
                this.tab === 'messages' ? 'social-tab-messages' : 'social-tab-feed'
            );
            this.syncTabsThumb(activeTab);
        });
        window.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && document.getElementById('page-social')?.classList.contains('active')) {
                this.handleSocialEscape();
            }
        });
        document.getElementById('profile-follow-btn')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-follow-user]');
            if (button) this.toggleFollow(button.dataset.followUser).catch(console.error);
        });
        document.getElementById('profile-block-btn')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-block-user]');
            if (!button) return;
            button.disabled = true;
            this.blockUser(button.dataset.blockUser).catch((error) => {
                button.disabled = false;
                showNotification(error?.message || 'Could not block this account', 'error');
            });
        });
    }
}

export const socialManager = new SocialManager();

export function syncSocialProfile(profile) {
    return socialManager.syncCurrentProfile(profile);
}
