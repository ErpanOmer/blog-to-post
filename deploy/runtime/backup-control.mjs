function reply(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function createBackupControl(manager) {
  return async (request) => {
    const url = new URL(request.url);
    const { pathname } = url;
    try {
      if (request.method === 'GET' && pathname === '/status') return reply(manager.status());
      if (request.method === 'GET' && pathname === '/overview') return reply(manager.overview());
      if (request.method === 'GET' && pathname === '/versions') {
        return reply(await manager.listVersions({ fresh: url.searchParams.get('fresh') === '1' }));
      }
      if (request.method !== 'POST') return reply({ message: '请求不支持' }, 405);
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object') return reply({ message: '请求内容无效' }, 400);
      if (pathname === '/configure') return reply(await manager.configure(body));
      if (pathname === '/discover') return reply(await manager.discover(body));
      if (pathname === '/bootstrap-restore') return reply(await manager.bootstrapRestore(body), 202);
      if (pathname === '/scopes') return reply(await manager.updateScopes(body.scopes));
      if (pathname === '/pause') return reply(await manager.setPaused(body.paused));
      if (pathname === '/delete-version') return reply(await manager.deleteVersion(body.versionId));
      if (pathname === '/clear') {
        const result = await manager.clearCloud({ mode: body.mode });
        return reply(result, result.accepted ? 202 : 200);
      }
      if (pathname === '/run') {
        if (!manager.config) return reply({ message: '请先配置 Cloudflare 备份' }, 400);
        if (manager.job) return reply({ message: '备份操作进行中' }, 409);
        manager.run('manual').catch(() => {});
        return reply({ accepted: true }, 202);
      }
      if (pathname === '/verify') return reply(await manager.verify(body.versionId));
      if (pathname === '/restore') {
        if (manager.job) return reply({ message: '备份操作进行中' }, 409);
        manager.restore(body.versionId).catch(() => {});
        return reply({ accepted: true }, 202);
      }
      return reply({ message: '请求不存在' }, 404);
    } catch (error) {
      return reply({ message: error instanceof Error ? error.message : '备份操作失败' }, 400);
    }
  };
}
