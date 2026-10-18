import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { CollectionsService } from './collections.service';
import { CreateCollectionDto, RenameCollectionDto } from './dto/collection.dto';

// Listes partagées du CinéClub : tout membre (ADMIN ou VIEWER) peut les gérer.
@Controller('collections')
export class CollectionsController {
  constructor(private readonly service: CollectionsService) {}

  @Get()
  list(
    @Query('mediaId', new DefaultValuePipe(undefined), new ParseIntPipe({ optional: true })) mediaId: number | undefined,
    @Req() req: { user: JwtPayload },
  ) {
    return this.service.list(this.requireCineClub(req.user), mediaId);
  }

  @Get(':id')
  findById(@Param('id', ParseIntPipe) id: number, @Req() req: { user: JwtPayload }) {
    return this.service.findById(id, this.requireCineClub(req.user));
  }

  @Post()
  create(@Body() dto: CreateCollectionDto, @Req() req: { user: JwtPayload }) {
    return this.service.create(this.requireCineClub(req.user), req.user.sub, dto.name, dto.mediaId);
  }

  @Patch(':id')
  rename(@Param('id', ParseIntPipe) id: number, @Body() dto: RenameCollectionDto, @Req() req: { user: JwtPayload }) {
    return this.service.rename(id, this.requireCineClub(req.user), dto.name);
  }

  @Delete(':id')
  delete(@Param('id', ParseIntPipe) id: number, @Req() req: { user: JwtPayload }) {
    return this.service.delete(id, this.requireCineClub(req.user));
  }

  @Put(':id/media/:mediaId')
  addMedia(
    @Param('id', ParseIntPipe) id: number,
    @Param('mediaId', ParseIntPipe) mediaId: number,
    @Req() req: { user: JwtPayload },
  ) {
    return this.service.addMedia(id, mediaId, this.requireCineClub(req.user), req.user.sub);
  }

  @Delete(':id/media/:mediaId')
  removeMedia(
    @Param('id', ParseIntPipe) id: number,
    @Param('mediaId', ParseIntPipe) mediaId: number,
    @Req() req: { user: JwtPayload },
  ) {
    return this.service.removeMedia(id, mediaId, this.requireCineClub(req.user));
  }

  private requireCineClub(user: JwtPayload): number {
    if (!user.cineClubId) throw new ForbiddenException('Aucun CineClub sélectionné');
    return user.cineClubId;
  }
}
