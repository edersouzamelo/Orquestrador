'use strict';

const {createTrustedCollector} = require('./collector');

// ORQ-P01, approved source of truth: EDE-383. No raw Linear description,
// credentials, author metadata or source snapshot are checked into this module.
const manifest = {
  id: 'ORQ-P01',
  repository: 'edersouzamelo/Orquestrador',
  revision: '2538dc5ac03baac6fe8afc78f07d152c2d132cad',
  issue: {
    id: 'EDE-387',
    project: 'OrqArq',
    updatedAt: '2026-12-18T05:52:12.019Z',
    titleHash: '0adc061233d837c2ae45dbfbf4df5faeca2170d8361e16fa39474c360daebec4',
    descriptionHash: 'c8016007217b95b0f40075e996c4bbbc49b1753497f9707c3cfa165bfe71ee04',
    labels: ['Semiautônoma', 'Baixo', 'Validação'],
    blockedBy: ['EDE-386'],
    blocks: ['EDE-392']
  },
  files: [
    {path: 'index.html', blobSha: '238702b960b527ee9b8ba2a3ff46a26dc07ca6d4',
      ranges: [[5, 5], [60, 70], [105, 105], [191, 195], [231, 252]]},
    {path: 'api/linear.js', blobSha: 'b8017cef893e84f3dad8e5a1d5751139f24a4021',
      ranges: [[5, 32]], redaction: 'linear-api-line21'},
    {path: 'theme.css', blobSha: '54d31f839d681def77ee95a1af46030ecf6c098d',
      ranges: [[176, 186]]}
  ],
  limits: {files: 3, lines: 120, bytes: 12 * 1024}
};

const collectPilotContext = createTrustedCollector(manifest);
const pilotRequest = Object.freeze({issueId: manifest.issue.id,
  repository: manifest.repository, revision: manifest.revision});
module.exports = {collectPilotContext, pilotRequest};
