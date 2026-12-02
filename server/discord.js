// 디스코드 쪽 adapter. 봇은 하나, 에이전트마다 이름·사진은 채널 웹훅 메시지로 다르게 보인다.
import { Client, GatewayIntentBits, Partials } from "discord.js";

const EDIT_EVERY_MS = 1500; // 웹훅 전송 한도 때문에 진행 상황은 한 메시지를 고쳐 쓴다
const LIMIT = 1900;

export function createDiscord({ token, allowedGuilds = [], log = console.log }) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    partials: [Partials.Channel],
  });
  const hooks = new Map(); // parentChannelId → webhook

  async function webhookFor(channel) {
    const parent = channel.isThread() ? channel.parent : channel;
    if (hooks.has(parent.id)) return hooks.get(parent.id);
    const list = await parent.fetchWebhooks();
    const hook =
      list.find((w) => w.owner?.id === client.user.id && w.token) ??
      (await parent.createWebhook({ name: "JARVISTHON" }));
    hooks.set(parent.id, hook);
    return hook;
  }

  const adapter = {
    async notice(msg, text) {
      await msg.raw.reply({ content: text, allowedMentions: { repliedUser: false } }).catch((e) => log(`notice 실패: ${e.message}`));
    },

    // 자비스 이름으로 메시지 하나를 띄우고, 진행 상황은 그 메시지를 고쳐 쓴다
    async start(msg, persona, firstText) {
      const channel = msg.raw.channel;
      const hook = await webhookFor(channel);
      const threadId = channel.isThread() ? channel.id : undefined;
      const base = { username: persona.name, avatarURL: persona.avatar, allowedMentions: { parse: [] }, threadId };
      const first = await hook.send({ ...base, content: firstText });
      let latest = null;
      let timer = null;
      let lastEdit = 0;
      let finished = false;

      const edit = (content) =>
        hook.editMessage(first.id, { content, threadId, allowedMentions: { parse: [] } }).catch((e) => log(`edit 실패: ${e.message}`));
      const flush = () => {
        timer = null;
        if (finished || latest == null) return;
        lastEdit = Date.now();
        edit(latest);
      };

      return {
        progress({ steps, tool, text }) {
          if (finished) return;
          const head = `⏳ 작업 중${steps ? ` · ${steps}단계` : ""}${tool ? ` · ${String(tool).slice(0, 60)}` : ""}`;
          const body = text ? `\n\n${text.length > LIMIT - 120 ? "…" + text.slice(-(LIMIT - 120)) : text}` : "";
          latest = head + body;
          if (!timer) timer = setTimeout(flush, Math.max(0, EDIT_EVERY_MS - (Date.now() - lastEdit)));
        },
        async finish(text) {
          finished = true;
          if (timer) clearTimeout(timer);
          if (text == null) return;
          const parts = split(text);
          await edit(parts[0]);
          for (const p of parts.slice(1)) await hook.send({ ...base, content: p });
        },
      };
    },
  };

  function attach(hub) {
    client.on("messageCreate", (m) => {
      if (m.author.bot || m.webhookId || !m.guild) return;
      if (allowedGuilds.length && !allowedGuilds.includes(m.guild.id)) return;
      if (!m.content && !m.attachments.size) return;
      hub
        .onChat({
          raw: m,
          userId: m.author.id,
          userName: m.member?.displayName ?? m.author.globalName ?? m.author.username,
          channelId: m.channel.id,
          text: m.content,
          attachments: [...m.attachments.values()].map((a) => ({ name: a.name, url: a.url })),
        })
        .catch((e) => log(`onChat 실패: ${e.stack ?? e}`));
    });
    client.once("clientReady", () => log(`discord ready: ${client.user.tag}`));
    return client.login(token);
  }

  return { adapter, attach };
}

function split(text) {
  const out = [];
  let s = String(text || "(빈 답)");
  while (s.length > LIMIT) {
    let cut = s.lastIndexOf("\n", LIMIT);
    if (cut < LIMIT / 2) cut = LIMIT;
    out.push(s.slice(0, cut));
    s = s.slice(cut).replace(/^\n/, "");
  }
  out.push(s);
  return out;
}
