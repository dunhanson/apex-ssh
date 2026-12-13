import { describe, expect, it } from 'vitest'
import type { HostConfig } from '@shared/types'
import { resolveJumpPath } from '@shared/jump-path'

function host(id: string, jumps?: HostConfig['jumps']): HostConfig {
  return { id, label: id, host: `${id}.example.test`, username: 'test', port: 22, auth: { type: 'password' }, jumps }
}

const saved = (hostId: string) => ({ type: 'saved' as const, hostId })

describe('跳板路径', () => {
  it('兼容直连数据并展开有序多级路径', () => {
    expect(resolveJumpPath(host('direct'), [])).toEqual([])
    const upstream = host('upstream')
    const downstream = host('downstream', [saved('upstream')])
    const target = host('target', [saved('downstream'), { type: 'direct', host: 'edge.example.test', port: 2222, username: 'test', auth: { type: 'password' } }])
    expect(resolveJumpPath(target, [downstream, upstream]).map(({ host, port }) => [host, port])).toEqual([
      ['upstream.example.test', 22], ['downstream.example.test', 22], ['edge.example.test', 2222]
    ])
  })

  it('定位缺失引用、自引用和间接循环', () => {
    expect(() => resolveJumpPath(host('target', [saved('missing')]), [])).toThrow('跳板 1 引用的主机已移除')
    expect(() => resolveJumpPath(host('target', [saved('target')]), [])).toThrow('循环引用')
    expect(() => resolveJumpPath(host('target', [saved('a')]), [host('a', [saved('b')]), host('b', [saved('a')])])).toThrow('跳板 1.1.1 存在循环引用')
  })

  it('按地址与端口判定重复并拒绝无效的直接配置', () => {
    const hop = { type: 'direct' as const, host: 'TARGET.example.test', port: 22, username: 'test', auth: { type: 'password' as const } }
    expect(() => resolveJumpPath(host('target', [hop]), [])).toThrow('在连接路径中重复')
    expect(resolveJumpPath(host('target', [{ ...hop, port: 2222 }]), [])).toHaveLength(1)
    expect(() => resolveJumpPath(host('target', [{ ...hop, port: 0 }]), [])).toThrow('配置无效')
  })
})
