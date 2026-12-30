import { Scope } from '../../common/context/scope.decorator';
import { Feature } from '../../common/features/feature.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { randomUUID as uuid } from 'crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestWithUser } from '../auth/express-request.interface';
import { BlogService } from './blog.service';
import { CreateBlogEntryDto } from './dto/create-blog-entry.dto';
import { UpdateBlogEntryDto } from './dto/update-blog-entry.dto';
import { GetBlogEntriesDto } from './dto/get-blog-entries.dto';
import { BlogEntryDto, VehicleCategoryDto } from './dto/blog-entry.dto';
import { BlogSeriesService } from './blog-series.service';
import {
  BlogSeriesDto,
  CreateBlogSeriesDto,
  GetBlogSeriesDto,
  RenameBlogSeriesDto,
} from './dto/blog-series.dto';
import { JournalAssistService } from './ai/journal-assist.service';
import { JournalQuotaService } from './ai/journal-quota.service';
import {
  JournalAssistDto,
  JournalAssistResultDto,
  JournalQuotaDto,
} from './dto/journal-assist.dto';

const blogImageStorage = diskStorage({
  destination: './uploads/blog',
  filename: (_req, file, cb) =>
    cb(null, `${uuid()}${extname(file.originalname)}`),
});

const blogImageFilter = (_req: any, file: Express.Multer.File, cb: any) => {
  if (!file.mimetype.match(/\/(jpg|jpeg|png|gif|webp)$/)) {
    return cb(new BadRequestException('Only image files are allowed'), false);
  }
  cb(null, true);
};

@ApiTags('blog')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Scope('any')
@Feature('journal')
@Controller('blog')
export class BlogController {
  constructor(
    private readonly blogService: BlogService,
    private readonly seriesService: BlogSeriesService,
    private readonly assistService: JournalAssistService,
    private readonly quotaService: JournalQuotaService,
  ) {}

  // Series and assistant routes must stay above `:id`.

  @Get('series')
  @ApiOperation({
    summary: "The user's journal series, optionally for one car",
  })
  @ApiResponse({ status: 200, type: [BlogSeriesDto] })
  getSeries(
    @Req() req: RequestWithUser,
    @Query() filters: GetBlogSeriesDto,
  ): Promise<BlogSeriesDto[]> {
    return this.seriesService.list(req.user.id, filters.car_id);
  }

  @Post('series')
  @ApiResponse({ status: 201, type: BlogSeriesDto })
  createSeries(
    @Req() req: RequestWithUser,
    @Body() dto: CreateBlogSeriesDto,
  ): Promise<BlogSeriesDto> {
    return this.seriesService.create(req.user.id, dto);
  }

  @Put('series/:id')
  @ApiResponse({ status: 200, type: BlogSeriesDto })
  renameSeries(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
    @Body() dto: RenameBlogSeriesDto,
  ): Promise<BlogSeriesDto> {
    return this.seriesService.rename(Number(id), req.user.id, dto.title);
  }

  @Delete('series/:id')
  @ApiOperation({ summary: 'Delete a series; its entries are kept' })
  deleteSeries(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<void> {
    return this.seriesService.remove(Number(id), req.user.id);
  }

  @Get('ai/quota')
  @ApiOperation({ summary: 'Whole-post generations left today and this week' })
  @ApiResponse({ status: 200, type: JournalQuotaDto })
  getAiQuota(@Req() req: RequestWithUser): Promise<JournalQuotaDto> {
    return this.quotaService.getQuota(req.user.id);
  }

  @Post('ai/assist')
  @ApiOperation({
    summary:
      'Proposes a corrected, laid out or generated version of a draft. Saves nothing.',
  })
  @ApiResponse({ status: 201, type: JournalAssistResultDto })
  assist(
    @Req() req: RequestWithUser,
    @Body() dto: JournalAssistDto,
  ): Promise<JournalAssistResultDto> {
    return this.assistService.assist(req.user.id, dto);
  }

  @Post('images')
  @ApiOperation({ summary: 'Upload a blog image' })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({
    status: 201,
    schema: { properties: { url: { type: 'string' } } },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: blogImageStorage,
      fileFilter: blogImageFilter,
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  uploadImage(@UploadedFile() file: Express.Multer.File): { url: string } {
    if (!file) throw new BadRequestException('No file provided');
    return { url: `/uploads/blog/${file.filename}` };
  }

  @Get('categories/vehicle')
  @ApiOperation({ summary: 'Get all vehicle entry categories' })
  @ApiResponse({ status: 200, type: [VehicleCategoryDto] })
  getVehicleCategories(): VehicleCategoryDto[] {
    return this.blogService.getVehicleCategories();
  }

  @Get()
  @ApiOperation({ summary: 'Get all blog entries for authenticated user' })
  @ApiResponse({ status: 200, type: [BlogEntryDto] })
  getEntries(
    @Req() req: RequestWithUser,
    @Query() filters: GetBlogEntriesDto,
  ): Promise<BlogEntryDto[]> {
    return this.blogService.getEntries(req.user.id, filters);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single blog entry' })
  @ApiResponse({ status: 200, type: BlogEntryDto })
  @ApiResponse({ status: 404, description: 'Not found' })
  getEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<BlogEntryDto> {
    return this.blogService.getEntry(Number(id), req.user.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a blog entry' })
  @ApiResponse({ status: 201, type: BlogEntryDto })
  createEntry(
    @Req() req: RequestWithUser,
    @Body() dto: CreateBlogEntryDto,
  ): Promise<BlogEntryDto> {
    return this.blogService.createEntry(req.user.id, dto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a blog entry' })
  @ApiResponse({ status: 200, type: BlogEntryDto })
  updateEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
    @Body() dto: UpdateBlogEntryDto,
  ): Promise<BlogEntryDto> {
    return this.blogService.updateEntry(Number(id), req.user.id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a blog entry' })
  @ApiResponse({ status: 200, type: BlogEntryDto })
  deleteEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<BlogEntryDto> {
    return this.blogService.deleteEntry(Number(id), req.user.id);
  }

  // Actions of a reader on someone else's trip story; trips are personal only.

  @Post(':id/hide')
  @Scope('personal')
  @ApiOperation({ summary: 'Remove a shared entry from my Journal list' })
  hideEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<void> {
    return this.blogService.hideEntry(Number(id), req.user.id);
  }

  @Delete(':id/hide')
  @Scope('personal')
  @ApiOperation({
    summary: 'Add a removed shared entry back to my Journal list',
  })
  unhideEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<void> {
    return this.blogService.unhideEntry(Number(id), req.user.id);
  }

  @Post(':id/copy')
  @Scope('personal')
  @ApiOperation({
    summary: 'My own draft copy of a shared entry, photos included',
  })
  @ApiResponse({ status: 201, type: BlogEntryDto })
  copyEntry(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<BlogEntryDto> {
    return this.blogService.copyEntry(Number(id), req.user.id);
  }

  @Patch(':id/pin')
  @ApiOperation({ summary: 'Toggle pin on a blog entry' })
  @ApiResponse({ status: 200, type: BlogEntryDto })
  togglePin(
    @Param('id') id: string,
    @Req() req: RequestWithUser,
  ): Promise<BlogEntryDto> {
    return this.blogService.togglePin(Number(id), req.user.id);
  }
}
