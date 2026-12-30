import {
  Body,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { Scope } from '../../common/context/scope.decorator';
import { Feature } from '../../common/features/feature.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestWithUser } from '../auth/express-request.interface';
import {
  TripReceiptExtractionRequestDto,
  TripReceiptExtractionResultDto,
} from './trip-receipt.dto';
import { TripReceiptService } from './trip-receipt.service';

@ApiTags('trip')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Scope('personal')
@Feature('trips')
@Controller('trip')
export class TripReceiptController {
  constructor(private readonly tripReceiptService: TripReceiptService) {}

  @Post('extract-receipt')
  @ApiOperation({
    summary:
      'Extract expense data from one road-trip receipt/bill photo or PDF (suggestion only, does not save)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: TripReceiptExtractionRequestDto })
  @ApiResponse({ status: 201, type: TripReceiptExtractionResultDto })
  @ApiResponse({
    status: 400,
    description: 'No file, or invalid lang/currency_hint.',
  })
  @ApiResponse({ status: 415, description: 'Unsupported file type.' })
  @ApiResponse({ status: 429, description: 'AI quota exceeded.' })
  @ApiResponse({
    status: 503,
    description: 'AI extraction service is temporarily unavailable.',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  async extractReceipt(
    @Req() req: RequestWithUser,
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { lang?: string; currency_hint?: string },
  ): Promise<TripReceiptExtractionResultDto> {
    return this.tripReceiptService.extract(file, req.user.id, {
      lang: body?.lang,
      currencyHint: body?.currency_hint,
    });
  }
}
