export async function readSecret(prompt) {
  if (!process.stdin.isTTY) throw new Error('请在交互式终端运行此工具');
  process.stderr.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  const chars = [];
  try {
    return await new Promise((resolve, reject) => {
      const onData = (chunk) => {
        for (const byte of chunk) {
          if (byte === 3) { cleanup(); reject(new Error('操作已取消')); return; }
          if (byte === 10 || byte === 13) { cleanup(); resolve(Buffer.from(chars).toString('utf8')); return; }
          if (byte === 8 || byte === 127) chars.pop();
          else chars.push(byte);
          if (chars.length > 4096) { cleanup(); reject(new Error('输入过长')); return; }
        }
      };
      const onEnd = () => { cleanup(); reject(new Error('输入已结束')); };
      const cleanup = () => { process.stdin.off('data', onData); process.stdin.off('end', onEnd); };
      process.stdin.on('data', onData);
      process.stdin.once('end', onEnd);
    });
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write('\n');
  }
}
