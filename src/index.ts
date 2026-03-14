#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  Client,
  GatewayIntentBits,
  TextChannel,
  DMChannel,
  Message,
  Guild,
  Channel,
  ChannelType,
} from "discord.js";

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;

if (!DISCORD_TOKEN) {
  console.error("Error: DISCORD_TOKEN environment variable is required");
  process.exit(1);
}

// Initialize Discord client with required intents
const discordClient = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers,
  ],
});

let discordReady = false;

discordClient.once("ready", () => {
  discordReady = true;
  console.error(`Discord bot logged in as ${discordClient.user?.tag}`);
});

discordClient.login(DISCORD_TOKEN).catch((err) => {
  console.error("Failed to login to Discord:", err.message);
  process.exit(1);
});

async function waitForDiscord(): Promise<void> {
  if (discordReady) return;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Discord login timeout")), 30000);
    discordClient.once("ready", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

// Tool definitions
const tools: Tool[] = [
  {
    name: "get_servers",
    description: "List all Discord servers (guilds) the bot is a member of",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "get_channels",
    description: "List all channels in a Discord server",
    inputSchema: {
      type: "object",
      properties: {
        server_id: {
          type: "string",
          description: "The Discord server (guild) ID",
        },
        channel_type: {
          type: "string",
          enum: ["text", "voice", "category", "all"],
          description: "Filter by channel type (default: text)",
        },
      },
      required: ["server_id"],
    },
  },
  {
    name: "get_messages",
    description: "Get recent messages from a Discord channel",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: {
          type: "string",
          description: "The Discord channel ID",
        },
        limit: {
          type: "number",
          description: "Number of messages to fetch (1-100, default: 50)",
        },
        before_message_id: {
          type: "string",
          description: "Fetch messages before this message ID (for pagination)",
        },
      },
      required: ["channel_id"],
    },
  },
  {
    name: "send_message",
    description: "Send a message to a Discord channel",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: {
          type: "string",
          description: "The Discord channel ID to send the message to",
        },
        content: {
          type: "string",
          description: "The message content to send",
        },
        reply_to_message_id: {
          type: "string",
          description: "Optional: message ID to reply to",
        },
      },
      required: ["channel_id", "content"],
    },
  },
  {
    name: "get_dms",
    description: "Get recent direct message conversations the bot has had",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Number of messages to fetch per conversation (1-50, default: 20)",
        },
      },
      required: [],
    },
  },
  {
    name: "search_messages",
    description: "Search for messages containing specific text in a server's channels",
    inputSchema: {
      type: "object",
      properties: {
        server_id: {
          type: "string",
          description: "The Discord server (guild) ID to search in",
        },
        query: {
          type: "string",
          description: "Text to search for in messages",
        },
        channel_id: {
          type: "string",
          description: "Optional: limit search to a specific channel",
        },
        limit: {
          type: "number",
          description: "Maximum number of results to return (1-100, default: 25)",
        },
      },
      required: ["server_id", "query"],
    },
  },
];

// Tool handlers
async function handleGetServers(): Promise<string> {
  await waitForDiscord();
  const guilds = discordClient.guilds.cache;

  if (guilds.size === 0) {
    return "The bot is not a member of any servers.";
  }

  const serverList = guilds.map((guild: Guild) => ({
    id: guild.id,
    name: guild.name,
    member_count: guild.memberCount,
    owner_id: guild.ownerId,
    created_at: guild.createdAt.toISOString(),
  }));

  return JSON.stringify(serverList, null, 2);
}

async function handleGetChannels(args: {
  server_id: string;
  channel_type?: string;
}): Promise<string> {
  await waitForDiscord();
  const guild = discordClient.guilds.cache.get(args.server_id);
  if (!guild) {
    throw new Error(`Server with ID ${args.server_id} not found or bot is not a member`);
  }

  const filterType = args.channel_type || "text";
  const channels = guild.channels.cache;

  const channelList = channels
    .filter((channel: Channel) => {
      if (filterType === "all") return true;
      if (filterType === "text") return channel.type === ChannelType.GuildText;
      if (filterType === "voice") return channel.type === ChannelType.GuildVoice;
      if (filterType === "category") return channel.type === ChannelType.GuildCategory;
      return channel.type === ChannelType.GuildText;
    })
    .map((channel: Channel) => {
      const base = {
        id: channel.id,
        name: (channel as TextChannel).name || "Unknown",
        type: ChannelType[channel.type],
      };
      if (channel.type === ChannelType.GuildText) {
        const textCh = channel as TextChannel;
        return {
          ...base,
          topic: textCh.topic || null,
          nsfw: textCh.nsfw,
          parent_category: textCh.parent?.name || null,
        };
      }
      return base;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return JSON.stringify(channelList, null, 2);
}

async function handleGetMessages(args: {
  channel_id: string;
  limit?: number;
  before_message_id?: string;
}): Promise<string> {
  await waitForDiscord();
  const channel = await discordClient.channels.fetch(args.channel_id);
  if (!channel || !(channel instanceof TextChannel)) {
    throw new Error(`Channel ${args.channel_id} not found or is not a text channel`);
  }

  const limit = Math.min(Math.max(args.limit || 50, 1), 100);
  const fetchOptions: { limit: number; before?: string } = { limit };
  if (args.before_message_id) {
    fetchOptions.before = args.before_message_id;
  }

  const messages = await channel.messages.fetch(fetchOptions);
  const messageList = messages.map((msg: Message) => ({
    id: msg.id,
    author: {
      id: msg.author.id,
      username: msg.author.username,
      display_name: msg.member?.displayName || msg.author.displayName,
      bot: msg.author.bot,
    },
    content: msg.content,
    timestamp: msg.createdAt.toISOString(),
    edited_at: msg.editedAt?.toISOString() || null,
    attachments: msg.attachments.map((att) => ({
      id: att.id,
      filename: att.name,
      url: att.url,
      size: att.size,
    })),
    embeds: msg.embeds.length,
    reactions: msg.reactions.cache.map((r) => ({
      emoji: r.emoji.name,
      count: r.count,
    })),
    reply_to: msg.reference?.messageId || null,
  }));

  const sorted = messageList.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  return JSON.stringify(sorted, null, 2);
}

async function handleSendMessage(args: {
  channel_id: string;
  content: string;
  reply_to_message_id?: string;
}): Promise<string> {
  await waitForDiscord();
  const channel = await discordClient.channels.fetch(args.channel_id);
  if (!channel || !(channel instanceof TextChannel)) {
    throw new Error(`Channel ${args.channel_id} not found or is not a text channel`);
  }

  const sendOptions: { content: string; reply?: { messageReference: string } } = {
    content: args.content,
  };

  if (args.reply_to_message_id) {
    sendOptions.reply = { messageReference: args.reply_to_message_id };
  }

  const sent = await channel.send(sendOptions);

  return JSON.stringify({
    success: true,
    message_id: sent.id,
    channel_id: sent.channelId,
    timestamp: sent.createdAt.toISOString(),
    content: sent.content,
  });
}

async function handleGetDMs(args: { limit?: number }): Promise<string> {
  await waitForDiscord();
  const limit = Math.min(Math.max(args.limit || 20, 1), 50);

  // Fetch cached DM channels
  const dmChannels = discordClient.channels.cache.filter(
    (ch): ch is DMChannel => ch.type === ChannelType.DM
  );

  if (dmChannels.size === 0) {
    return JSON.stringify({
      message: "No DM conversations found in cache. DMs are only available after the bot has received messages.",
      conversations: [],
    });
  }

  const conversations = await Promise.all(
    dmChannels.map(async (dmChannel: DMChannel) => {
      try {
        const messages = await dmChannel.messages.fetch({ limit });
        const msgList = messages.map((msg: Message) => ({
          id: msg.id,
          author: {
            id: msg.author.id,
            username: msg.author.username,
            bot: msg.author.bot,
          },
          content: msg.content,
          timestamp: msg.createdAt.toISOString(),
        }));

        return {
          channel_id: dmChannel.id,
          recipient: {
            id: dmChannel.recipient?.id,
            username: dmChannel.recipient?.username,
          },
          messages: msgList.sort(
            (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
          ),
        };
      } catch {
        return {
          channel_id: dmChannel.id,
          error: "Failed to fetch messages",
        };
      }
    })
  );

  return JSON.stringify(conversations, null, 2);
}

async function handleSearchMessages(args: {
  server_id: string;
  query: string;
  channel_id?: string;
  limit?: number;
}): Promise<string> {
  await waitForDiscord();
  const guild = discordClient.guilds.cache.get(args.server_id);
  if (!guild) {
    throw new Error(`Server ${args.server_id} not found or bot is not a member`);
  }

  const limit = Math.min(Math.max(args.limit || 25, 1), 100);
  const query = args.query.toLowerCase();
  const results: object[] = [];

  // Determine which channels to search
  let channelsToSearch: TextChannel[];
  if (args.channel_id) {
    const ch = guild.channels.cache.get(args.channel_id);
    if (!ch || ch.type !== ChannelType.GuildText) {
      throw new Error(`Channel ${args.channel_id} not found or not a text channel`);
    }
    channelsToSearch = [ch as TextChannel];
  } else {
    channelsToSearch = guild.channels.cache
      .filter((ch): ch is TextChannel => ch.type === ChannelType.GuildText)
      .map((ch) => ch);
  }

  // Search each channel (fetch recent messages and filter)
  for (const channel of channelsToSearch) {
    if (results.length >= limit) break;
    try {
      const messages = await channel.messages.fetch({ limit: 100 });
      for (const msg of messages.values()) {
        if (results.length >= limit) break;
        if (
          msg.content.toLowerCase().includes(query) ||
          msg.author.username.toLowerCase().includes(query)
        ) {
          results.push({
            id: msg.id,
            channel: {
              id: channel.id,
              name: channel.name,
            },
            author: {
              id: msg.author.id,
              username: msg.author.username,
              display_name: msg.member?.displayName || msg.author.displayName,
            },
            content: msg.content,
            timestamp: msg.createdAt.toISOString(),
            url: msg.url,
          });
        }
      }
    } catch {
      // Skip channels where we lack permissions
    }
  }

  // Sort by timestamp descending (newest first)
  results.sort(
    (a, b) =>
      new Date((b as { timestamp: string }).timestamp).getTime() -
      new Date((a as { timestamp: string }).timestamp).getTime()
  );

  return JSON.stringify(
    {
      query: args.query,
      server_id: args.server_id,
      total_results: results.length,
      results,
    },
    null,
    2
  );
}

// MCP Server setup
const server = new Server(
  {
    name: "@striderlabs/mcp-discord",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result: string;

    switch (name) {
      case "get_servers":
        result = await handleGetServers();
        break;
      case "get_channels":
        result = await handleGetChannels(args as { server_id: string; channel_type?: string });
        break;
      case "get_messages":
        result = await handleGetMessages(
          args as { channel_id: string; limit?: number; before_message_id?: string }
        );
        break;
      case "send_message":
        result = await handleSendMessage(
          args as { channel_id: string; content: string; reply_to_message_id?: string }
        );
        break;
      case "get_dms":
        result = await handleGetDMs(args as { limit?: number });
        break;
      case "search_messages":
        result = await handleSearchMessages(
          args as {
            server_id: string;
            query: string;
            channel_id?: string;
            limit?: number;
          }
        );
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [{ type: "text", text: result }],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [{ type: "text", text: `Error: ${message}` }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("@striderlabs/mcp-discord server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
