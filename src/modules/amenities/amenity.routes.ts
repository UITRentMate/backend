import { Router } from 'express';
import { AmenityController } from './amenity.controller';

export const amenityRouter = Router();

// Public: trả về danh mục tiện ích để lọc phòng (SearchBar) và chọn tiện ích khi tạo/sửa khu trọ/phòng
amenityRouter.get('/api/v1/amenities', AmenityController.listAmenities);
