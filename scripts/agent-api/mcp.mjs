// MCP over newline-delimited JSON-RPC on stdio. stdout is reserved for replies.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { feeds, getFeed, quoteExactInputSingle } from '../../docs/api/v1/sdk.js';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const chainId = { type: 'integer', minimum: 1 };
const addr = { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' };
const tools = feeds.map(name => ({
  name: `v3_${name}`,
  description: `Read SoneVibe DEX V3 ${name}, optionally by chain. Check sources[].fresh. APR is variable, not guaranteed.`,
  inputSchema: { type: 'object', properties: { chainId }, additionalProperties: false },
  annotations: { readOnlyHint: true }
}));
tools.push({
  name: 'v3_quote',
  description: 'Simulate one indexed V3 pool via eth_call. amountIn is a positive decimal string of raw token units.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: { chainId, pool: addr, tokenIn: addr, amountIn: { type: 'string', pattern: '^[1-9][0-9]{0,77}$' } },
    required: ['chainId', 'pool', 'tokenIn', 'amountIn']
  },
  annotations: { readOnlyHint: true }
});

async function runTool(tool, args) {
  const { properties, required = [] } = tool.inputSchema;
  if (!args || typeof args !== 'object' || Array.isArray(args)
      || Object.keys(args).some(k => !Object.hasOwn(properties, k))
      || required.some(k => !Object.hasOwn(args, k))
      || ('chainId' in args && (!Number.isSafeInteger(args.chainId) || args.chainId <= 0))) {
    throw new Error('Invalid tool arguments');
  }
  if (tool.name !== 'v3_quote') return getFeed(tool.name.slice(3), args.chainId);
  // Only operator-installed RPC endpoints, never a URL provided by the model.
  const file = new URL('../../docs/api/v1/contracts.json', import.meta.url);
  const network = JSON.parse(readFileSync(file, 'utf8')).contracts.find(c => c.chainId === args.chainId);
  if (!network?.rpcUrls[0]) throw new Error('Unsupported chainId');
  return quoteExactInputSingle({ ...args, rpcUrl: network.rpcUrls[0] });
}

function reply(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    reply(null, { error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    reply(null, { error: { code: -32600, message: 'Invalid request' } });
    continue;
  }
  const { id, method, params } = message;
  if (id === undefined) continue; // Notifications, including initialized.
  if (method === 'initialize') {
    const version = params?.protocolVersion;
    reply(id, { result: {
      protocolVersion: versions.includes(version) ? version : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'sonevibe-v3', version: '1.0.0' }
    } });
  } else if (method === 'ping') {
    reply(id, { result: {} });
  } else if (method === 'tools/list') {
    reply(id, { result: { tools } });
  } else if (method === 'tools/call') {
    const tool = tools.find(t => t.name === params?.name);
    if (!tool) {
      reply(id, { error: { code: -32602, message: 'Unknown tool' } });
      continue;
    }
    try {
      const value = await runTool(tool, params.arguments ?? {});
      reply(id, { result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
    } catch (error) {
      reply(id, { result: { isError: true, content: [{ type: 'text', text: error.message }] } });
    }
  } else {
    reply(id, { error: { code: -32601, message: 'Method not found' } });
  }
}
