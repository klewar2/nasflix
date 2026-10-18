import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateCollectionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(60) name: string;
  @IsOptional() @IsInt() mediaId?: number;
}

export class RenameCollectionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(60) name: string;
}
