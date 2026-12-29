const express = require('express')
const cors = require('cors')
const multer = require('multer')
const { PDFParse } = require('pdf-parse')
const { spawn } = require('child_process')
const path = require('path')

const app = express()
const PORT = 5000

app.use(cors())
app.use(express.json())

// --------------------------------------------------
// FILE UPLOAD CONFIGURATION
// --------------------------------------------------

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowed = ['.pdf', '.txt']

        const extension = file.originalname
            .substring(file.originalname.lastIndexOf('.'))
            .toLowerCase()

        if (allowed.includes(extension)) {
            cb(null, true)
        } else {
            cb(new Error('Only PDF and TXT files are supported'))
        }
    }
})

// --------------------------------------------------
// SEMANTIC SEARCH ENGINE
// --------------------------------------------------

function runSemanticSearch(requirement, sentences) {
    return new Promise((resolve, reject) => {

        const scriptPath = path.join(
            __dirname,
            '..',
            'semantic',
            'semantic_search.py'
        )

        const pythonPath = path.join(
            __dirname,
            '..',
            'semantic',
            'venv',
            'Scripts',
            'python.exe'
        )

        const python = spawn(pythonPath, [scriptPath])

        let output = ''
        let errorOutput = ''

        python.stdout.on('data', data => {
            output += data.toString()
        })

        python.stderr.on('data', data => {
            errorOutput += data.toString()
        })

        python.stdin.write(JSON.stringify({ requirement, sentences }))
        python.stdin.end()


        python.on('close', code => {

            if (code !== 0) {
                reject(
                    new Error(
                        errorOutput ||
                        `Python process exited with code ${code}`
                    )
                )

                return
            }

            try {
                const result = JSON.parse(output)

                resolve(result)

            } catch (error) {

                reject(
                    new Error(
                        `Invalid response from semantic engine: ${error.message}`
                    )
                )
            }
        })
    })
}

// --------------------------------------------------
// REQUIREMENT EXTRACTION
// --------------------------------------------------

function extractRequirements(text) {

    const lines = text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)

    const requirementKeywords = [
        'shall',
        'must',
        'should',
        'required',
        'requirement',
        'needs to',
        'expected to'
    ]

    const requirements = lines
        .filter(line => {

            const lower = line.toLowerCase()

            return requirementKeywords.some(keyword =>
                lower.includes(keyword)
            )
        })
        .slice(0, 20)
        .map((line, index) => ({
            id: `R${index + 1}`,
            text: line
        }))

    return requirements
}

// --------------------------------------------------
// SEMANTIC EVIDENCE SEARCH
// --------------------------------------------------


async function findSemanticEvidence(text, requirements) {

    const sentences = text
        .replace(/\s+/g, ' ')
        .split(/(?<=[.!?])\s+/)
        .map(sentence => sentence.trim())
        .filter(sentence => sentence.length > 20)

    const evidence = []

    for (const requirement of requirements) {

        // Exclude the requirement itself from evidence candidates.
        const requirementText = requirement.text
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, '')
            .replace(/\s+/g, ' ')
            .trim()

        const candidateSentences = sentences.filter(sentence => {
            const normalized = sentence
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, '')
                .replace(/\s+/g, ' ')
                .trim()

            return normalized !== requirementText
        })

        if (candidateSentences.length === 0) {
            evidence.push({
                requirementId: requirement.id,
                requirement: requirement.text,
                evidence: 'No independent supporting evidence found',
                status: 'NOT VERIFIED',
                confidence: 'Low',
                similarity: 0,
                reason: 'No independent evidence statements were available.'
            })
            continue
        }

        const results = await runSemanticSearch(
            requirement.text,
            candidateSentences
        )

        const bestResult = results[0]

        if (!bestResult) {
            evidence.push({
                requirementId: requirement.id,
                requirement: requirement.text,
                evidence: 'No supporting evidence found',
                status: 'NOT VERIFIED',
                confidence: 'Low',
                similarity: 0,
                reason: 'No relevant evidence candidate was retrieved.'
            })
            continue
        }

        const similarity = bestResult.similarity

        let status
        let confidence
        let reason

        if (similarity >= 0.65) {
            status = 'REVIEW'
            confidence = 'High'
            reason = 'Strong semantic match found. Review the evidence to confirm requirement satisfaction.'
        } else if (similarity >= 0.45) {
            status = 'REVIEW'
            confidence = 'Medium'
            reason = 'Partial semantic match found. Additional evidence may be needed.'
        } else {
            status = 'NOT VERIFIED'
            confidence = 'Low'
            reason = 'No sufficiently relevant supporting evidence was retrieved.'
        }

        evidence.push({
            requirementId: requirement.id,
            requirement: requirement.text,
            evidence: bestResult.sentence,
            status,
            confidence,
            similarity,
            reason
        })
    }

    return evidence
}


// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/api/health', (req, res) => {

    res.json({
        status: 'ok',
        message: 'UNFOG backend is running'
    })
})

// --------------------------------------------------
// MAIN DOCUMENT UPLOAD + PROCESSING PIPELINE
// --------------------------------------------------

app.post(
    '/api/documents/upload',
    upload.single('document'),
    async (req, res) => {

        try {

            if (!req.file) {

                return res.status(400).json({
                    error: 'No document uploaded'
                })
            }

            console.log(
                `Processing document: ${req.file.originalname}`
            )

            // ------------------------------------------
            // STEP 1: EXTRACT TEXT
            // ------------------------------------------

            let text = ''

            if (req.file.mimetype === 'application/pdf') {
                const parser = new PDFParse({ data: req.file.buffer })

                try {
                    const result = await parser.getText()
                    text = result.text
                } finally {
                    await parser.destroy()
                }
            } else {
                text = req.file.buffer.toString('utf-8')
            }

            if (!text.trim()) {

                return res.status(400).json({
                    error: 'Could not extract text from document'
                })
            }

            console.log(
                `Extracted ${text.length} characters`
            )

            // ------------------------------------------
            // STEP 2: EXTRACT REQUIREMENTS
            // ------------------------------------------

            const requirements = extractRequirements(text)

            console.log(
                `Extracted ${requirements.length} requirements`
            )

            // ------------------------------------------
            // STEP 3: SEMANTIC EVIDENCE RETRIEVAL
            // ------------------------------------------

            let evidence = []

            if (requirements.length > 0) {

                evidence = await findSemanticEvidence(
                    text,
                    requirements
                )
            }

            console.log(
                `Generated ${evidence.length} evidence results`
            )

            // ------------------------------------------
            // STEP 4: RETURN COMPLETE RESULT
            // ------------------------------------------

            res.json({

                success: true,

                filename: req.file.originalname,

                text: text,

                characterCount: text.length,

                requirements: requirements,

                evidence: evidence
            })

        } catch (error) {

            console.error(
                'Document processing error:',
                error
            )

            res.status(500).json({

                error: 'Failed to process document',

                details: error.message
            })
        }
    }
)

// --------------------------------------------------
// REQUIREMENT EXTRACTION ENDPOINT
// --------------------------------------------------

app.post(
    '/api/requirements/extract',
    (req, res) => {

        try {

            const { text } = req.body

            if (!text || !text.trim()) {

                return res.status(400).json({
                    error: 'Document text is required'
                })
            }

            const requirements =
                extractRequirements(text)

            res.json({

                count: requirements.length,

                requirements: requirements
            })

        } catch (error) {

            console.error(
                'Requirement extraction error:',
                error
            )

            res.status(500).json({

                error:
                    'Failed to extract requirements'
            })
        }
    }
)

// --------------------------------------------------
// STANDALONE SEMANTIC EVIDENCE ENDPOINT
// --------------------------------------------------

app.post(
    '/api/evidence/search',
    async (req, res) => {

        try {

            const { text, requirements } = req.body

            if (
                !text ||
                !requirements ||
                !requirements.length
            ) {

                return res.status(400).json({

                    error:
                        'Document text and requirements are required'
                })
            }

            const evidence =
                await findSemanticEvidence(
                    text,
                    requirements
                )

            res.json({

                evidence: evidence
            })

        } catch (error) {

            console.error(
                'Semantic evidence search error:',
                error
            )

            res.status(500).json({

                error:
                    'Failed to perform semantic evidence search',

                details:
                    error.message
            })
        }
    }
)

// --------------------------------------------------
// GLOBAL ERROR HANDLER
// --------------------------------------------------

app.use(
    (err, req, res, next) => {

        console.error(
            'Server error:',
            err
        )

        res.status(400).json({

            error: err.message
        })
    }
)

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, () => {

    console.log(
        `UNFOG backend running on http://localhost:${PORT}`
    )
})