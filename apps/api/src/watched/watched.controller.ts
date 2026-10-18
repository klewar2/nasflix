import { Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Put, Req } from '@nestjs/common';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { WatchedService } from './watched.service';

@Controller('watched')
export class WatchedController {
  constructor(private readonly service: WatchedService) {}

  @Get()
  list(@Req() req: { user: JwtPayload }) {
    return this.service.listMediaIds(req.user.sub, this.requireCineClub(req.user));
  }

  @Get('media/:mediaId')
  getForMedia(@Param('mediaId', ParseIntPipe) mediaId: number, @Req() req: { user: JwtPayload }) {
    return this.service.getForMedia(mediaId, req.user.sub, this.requireCineClub(req.user));
  }

  @Put('media/:mediaId')
  markMedia(@Param('mediaId', ParseIntPipe) mediaId: number, @Req() req: { user: JwtPayload }) {
    return this.service.markMedia(mediaId, req.user.sub, this.requireCineClub(req.user));
  }

  @Delete('media/:mediaId')
  unmarkMedia(@Param('mediaId', ParseIntPipe) mediaId: number, @Req() req: { user: JwtPayload }) {
    return this.service.unmarkMedia(mediaId, req.user.sub, this.requireCineClub(req.user));
  }

  @Put('episodes/:episodeId')
  markEpisode(@Param('episodeId', ParseIntPipe) episodeId: number, @Req() req: { user: JwtPayload }) {
    return this.service.markEpisode(episodeId, req.user.sub, this.requireCineClub(req.user));
  }

  @Delete('episodes/:episodeId')
  unmarkEpisode(@Param('episodeId', ParseIntPipe) episodeId: number, @Req() req: { user: JwtPayload }) {
    return this.service.unmarkEpisode(episodeId, req.user.sub, this.requireCineClub(req.user));
  }

  private requireCineClub(user: JwtPayload): number {
    if (!user.cineClubId) throw new ForbiddenException('Aucun CineClub sélectionné');
    return user.cineClubId;
  }
}
