import MessageStream from '@haraka/message-stream'

import AttachmentStream from './lib/attachment-stream.js'
import Body from './lib/body.js'
import Header from './lib/header.js'

/**
 * @param {Header} header the attachment's MIME headers
 * @param {ConstructorParameters<typeof AttachmentStream>[1]} [options]
 * @returns {AttachmentStream}
 */
const createAttachmentStream = (header, options) =>
  new AttachmentStream(header, options)

export { Header, Body, MessageStream as stream, createAttachmentStream }
