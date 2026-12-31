import MessageStream from '@haraka/message-stream'

import AttachmentStream from './lib/attachment-stream.js'
import Body from './lib/body.js'
import Header from './lib/header.js'
import { set_logger } from './lib/logger.js'

/**
 * @param {Header} header the attachment's MIME headers
 * @returns {AttachmentStream}
 */
const createAttachmentStream = (header) => new AttachmentStream(header)

export {
  Header,
  Body,
  MessageStream as stream,
  createAttachmentStream,
  set_logger,
}
