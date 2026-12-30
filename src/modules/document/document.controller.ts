import { Scope } from '../../common/context/scope.decorator';
import { Feature, NoFeature } from '../../common/features/feature.decorator';
import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RequestWithUser } from '../auth/express-request.interface';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage, memoryStorage } from 'multer';
import { extname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { DocumentService } from './document.service';
import { DocumentExtractionService } from './document-extraction.service';
import { CreateDocumentDto } from './dto/create-document.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import { DocumentDto } from './dto/document.dto';
import { DocumentFileLinkDto } from './dto/document-file-link.dto';
import { ExtractionResultDto } from './dto/extraction-result.dto';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiConsumes,
  ApiBody,
  ApiQuery,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

const uploadStorage = diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'uploads',
      'documents',
    );
    if (!existsSync(uploadDir)) {
      mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, uniqueSuffix + extname(file.originalname));
  },
});

@ApiTags('document')
@UseGuards(JwtAuthGuard)
@Scope('personal', 'business')
@Feature('documents')
@Controller('document')
export class DocumentController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly extractionService: DocumentExtractionService,
  ) {}

  @Get('all')
  @ApiOperation({
    summary:
      'Get all documents for the authenticated user (owned + shared cars)',
  })
  @ApiResponse({ status: 200, type: [DocumentDto] })
  async getAllDocuments(@Req() req: RequestWithUser): Promise<DocumentDto[]> {
    return this.documentService.getAllDocumentsByUser(req.user.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a new document' })
  @ApiResponse({ status: 201, type: DocumentDto })
  async createDocument(
    @Req() req: RequestWithUser,
    @Body() createDocumentDto: CreateDocumentDto,
  ): Promise<DocumentDto> {
    return this.documentService.createDocument(createDocumentDto, req.user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get document by ID' })
  @ApiResponse({ status: 200, type: DocumentDto })
  @ApiResponse({ status: 404, description: 'Document not found.' })
  async getDocument(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
  ): Promise<DocumentDto | null> {
    return this.documentService.getDocument(Number(id), req.user.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a document' })
  @ApiResponse({ status: 200, type: DocumentDto })
  @ApiResponse({ status: 404, description: 'Document not found.' })
  async updateDocument(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() updateDocumentDto: UpdateDocumentDto,
  ): Promise<DocumentDto> {
    return this.documentService.updateDocument(
      Number(id),
      updateDocumentDto,
      req.user.id,
    );
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a document' })
  @ApiResponse({ status: 200, type: DocumentDto })
  async deleteDocument(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
  ): Promise<DocumentDto> {
    return this.documentService.deleteDocument(Number(id), req.user.id);
  }

  @Get(':id/file')
  @ApiOperation({
    summary: 'Get a fresh, temporary link to the file attached to a document',
    description:
      'Returns a short-lived URL for the attached file. `mode=inline` (default) is meant for ' +
      'previewing it in the app; `mode=download` returns a URL that saves the file under its ' +
      'original name. Only the car owner and users the car is shared with can call this.',
  })
  @ApiQuery({ name: 'mode', required: false, enum: ['inline', 'download'] })
  @ApiResponse({ status: 200, type: DocumentFileLinkDto })
  @ApiResponse({
    status: 404,
    description: 'Document not found, or it has no file attached.',
  })
  async getDocumentFileLink(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Query('mode') mode?: string,
  ): Promise<DocumentFileLinkDto> {
    return this.documentService.getFileLink(
      Number(id),
      req.user.id,
      mode === 'download',
    );
  }

  @Get('car/:carId')
  @ApiOperation({ summary: 'Get all documents for a specific car' })
  @ApiResponse({ status: 200, type: [DocumentDto] })
  async getDocumentsByCarId(
    @Req() req: RequestWithUser,
    @Param('carId') carId: string,
  ): Promise<DocumentDto[]> {
    return this.documentService.getDocumentsByCarId(Number(carId), req.user.id);
  }

  @Post('extract')
  @NoFeature() // shared by documents, car registration (talon scan), sale-contract (ID scan) and photo-scan flows (fuel/charging/odometer) — not gated behind 'documents'
  @ApiOperation({
    summary:
      'Extract fields from an uploaded document file (returns suggestions only — does not save)',
    description:
      'Upload a PDF document to have its fields extracted and returned as suggestions. ' +
      'No data is stored. The user must review and confirm the extracted values before saving. ' +
      'Currently supports Romanian RCA insurance PDFs.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({ status: 200, type: ExtractionResultDto })
  @ApiResponse({
    status: 400,
    description: 'No file provided or file could not be read.',
  })
  @ApiResponse({ status: 415, description: 'Unsupported file type.' })
  @ApiResponse({
    status: 503,
    description:
      'AI extraction service is temporarily unavailable (high demand).',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  async extractDocument(
    @Req() req: RequestWithUser,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ExtractionResultDto> {
    if (!file)
      throw new BadRequestException(
        'No file uploaded. Please attach a file with the field name "file".',
      );
    return this.extractionService.extract(
      file.buffer,
      file.mimetype,
      req.user.id,
    );
  }

  @Post(':id/upload')
  @ApiOperation({ summary: 'Upload a file for a document' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({ status: 201, type: DocumentDto })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: uploadStorage,
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  async uploadFile(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<DocumentDto> {
    return this.documentService.updateDocumentFile(
      Number(id),
      file,
      req.user.id,
    );
  }
}
