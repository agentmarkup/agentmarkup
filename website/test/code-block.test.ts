import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CodeBlock from '../src/CodeBlock'

function codeContent(code: string): string {
  const html = renderToStaticMarkup(createElement(CodeBlock, { code }))
  const match = html.match(/<span class="code-content">([\s\S]*?)<\/span>/)
  if (!match) throw new Error('code-content span not found')
  return match[1]
}

describe('CodeBlock', () => {
  it('keeps a package@version string out of Cloudflare email obfuscation', () => {
    expect(codeContent('npx -y @agentmarkup/cli@0.10.0 mcp')).toBe(
      '<!--email_off-->npx -y @agentmarkup/cli@0.10.0 mcp<!--/email_off-->'
    )
  })

  it('escapes markup in the code, including a comment that would end the opt-out', () => {
    expect(codeContent('<b>a & b</b> <!--/email_off--> x@1.2.3')).toBe(
      '<!--email_off-->&lt;b&gt;a &amp; b&lt;/b&gt; &lt;!--/email_off--&gt; x@1.2.3<!--/email_off-->'
    )
  })
})
