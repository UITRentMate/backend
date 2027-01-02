import { SEED_IDS } from './seed.helpers';

const cid = (prefix: string, seq: number): string =>
  `${prefix}-0000-4000-8000-${String(seq).padStart(12, '0')}`;

/**
 * 28 URL ảnh nội thất/căn hộ thật từ Unsplash (đã xác minh HTTP 200 image/jpeg).
 */
export const VERIFIED_ROOM_PHOTOS = [
  'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1502672260266-1c1ef2d93688?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1560448204-e02f11c3d0e2?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1540518614846-7eded433c457?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1560185007-cde436f6a4d0?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1560185127-6ed189bf02f4?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1484154218962-a197022b5858?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1505691938895-1758d7feb511?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1536376072261-38c75010e6c9?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1554995207-c18c203602cb?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1595526114035-0d45ed16cfbf?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1598928506311-c55ded91a20c?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1586023492125-27b2c045efd7?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1513694203232-719a280e022f?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1493809842364-78817add7ffb?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1507089947368-19c1da9775ae?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1556912172-45b7abe8b7e1?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1560184897-ae75f418493e?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1616594039964-ae9021a400a0?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1584622650111-993a426fbf0a?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1600566753376-12c8ab7fb75b?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1512917774080-9991f1c4c750?auto=format&fit=crop&w=1200&q=80',
] as const;

export const EXTRA_PROPERTY_IDS = {
  propD: cid('12000000', 4),
  propE: cid('12000000', 5),
  propF: cid('12000000', 6),
} as const;

export const EXTRA_ROOM_IDS = {
  b202: cid('13000000', 12),
  b301: cid('13000000', 13),
  c201: cid('13000000', 14),
  c202: cid('13000000', 15),
  d101: cid('13000000', 16),
  d102: cid('13000000', 17),
  d201: cid('13000000', 18),
  d202: cid('13000000', 19),
  d203: cid('13000000', 20),
  e101: cid('13000000', 21),
  e102: cid('13000000', 22),
  e201: cid('13000000', 23),
  e202: cid('13000000', 24),
  f101: cid('13000000', 25),
  f102: cid('13000000', 26),
  f201: cid('13000000', 27),
  f202: cid('13000000', 28),
  a302: cid('13000000', 29),
  d301: cid('13000000', 30),
} as const;

export interface SeedPropertyDefinition {
  id: string;
  landlordId: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  houseRules: string;
  coverImageUrl: string;
  status: 'ACTIVE';
}

export interface SeedRoomDefinition {
  id: string;
  propertyId: string;
  roomCode: string;
  description: string;
  floor: number;
  areaM2: number;
  maxOccupants: number;
  monthlyRent: number;
  depositRequired: number;
  electricityRate: number;
  waterRate: number;
  occupancyStatus: 'VACANT' | 'HELD' | 'RENTED' | 'MAINTENANCE';
  visibilityStatus: 'VISIBLE' | 'HIDDEN';
  adminLocked?: boolean;
  adminLockReason?: string;
  hasBalcony?: boolean;
  photoUrls: readonly [string, string, string];
  imageIds: readonly [string, string, string];
  serviceFees: ReadonlyArray<{ id: string; feeName: string; monthlyAmount: number; isRequired: boolean }>;
}

const roomPhotos = (index: number): readonly [string, string, string] => [
  VERIFIED_ROOM_PHOTOS[index % VERIFIED_ROOM_PHOTOS.length],
  VERIFIED_ROOM_PHOTOS[(index + 7) % VERIFIED_ROOM_PHOTOS.length],
  VERIFIED_ROOM_PHOTOS[(index + 17) % VERIFIED_ROOM_PHOTOS.length],
];

const roomImageIds = (roomSeq: number, existingFirst?: string): readonly [string, string, string] => [
  existingFirst ?? cid('14000000', roomSeq * 10 + 1),
  cid('14000000', roomSeq * 10 + 2),
  cid('14000000', roomSeq * 10 + 3),
];

export const SEED_PROPERTIES: readonly SeedPropertyDefinition[] = [
  {
    id: SEED_IDS.properties.propA,
    landlordId: SEED_IDS.users.landlord1,
    name: 'Khu trọ Hòa Hưng',
    address: '120 Cách Mạng Tháng 8, Phường 10, Quận 3, TP.HCM',
    latitude: 10.77758,
    longitude: 106.68089,
    houseRules: 'Giữ yên tĩnh sau 22h30, không nuôi thú cưng lớn trong phòng.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[24],
    status: 'ACTIVE',
  },
  {
    id: SEED_IDS.properties.propB,
    landlordId: SEED_IDS.users.landlord1,
    name: 'Căn hộ Mini Làng Đại Học',
    address: 'Đường Hàn Thuyên, Khu phố 6, TP. Thủ Đức, TP.HCM',
    latitude: 10.870008,
    longitude: 106.803054,
    houseRules: 'Cổng khóa vân tay 24/7, khách ở qua đêm cần đăng ký tạm trú.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[25],
    status: 'ACTIVE',
  },
  {
    id: SEED_IDS.properties.propC,
    landlordId: SEED_IDS.users.landlord2,
    name: 'Nhà trọ Tân Bình',
    address: '45 Nguyễn Thái Bình, Phường 4, Tân Bình, TP.HCM',
    latitude: 10.79958,
    longitude: 106.65384,
    houseRules: 'Không hút thuốc tại hành lang chung, giữ vệ sinh khu vực gửi xe.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[26],
    status: 'ACTIVE',
  },
  {
    id: EXTRA_PROPERTY_IDS.propD,
    landlordId: SEED_IDS.users.landlord1,
    name: 'Khu trọ Sư Vạn Hạnh',
    address: '218 Sư Vạn Hạnh, Phường 12, Quận 10, TP.HCM',
    latitude: 10.77074,
    longitude: 106.66739,
    houseRules: 'Giờ giấc tự do bằng thẻ từ, phân loại rác tại tầng trệt.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[27],
    status: 'ACTIVE',
  },
  {
    id: EXTRA_PROPERTY_IDS.propE,
    landlordId: SEED_IDS.users.landlord2,
    name: 'Studio D2 Bình Thạnh',
    address: '72 Nguyễn Gia Trí, Phường 25, Bình Thạnh, TP.HCM',
    latitude: 10.80312,
    longitude: 106.71559,
    houseRules: 'Hạn chế khoan tường; nuôi mèo nhỏ cần báo trước với chủ trọ.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[1],
    status: 'ACTIVE',
  },
  {
    id: EXTRA_PROPERTY_IDS.propF,
    landlordId: SEED_IDS.users.landlord2,
    name: 'Căn hộ Mini Phan Văn Trị',
    address: '305 Phan Văn Trị, Phường 11, Gò Vấp, TP.HCM',
    latitude: 10.81956,
    longitude: 106.69049,
    houseRules: 'Có chỗ phơi đồ riêng trên sân thượng, giữ yên tĩnh sau 23h00.',
    coverImageUrl: VERIFIED_ROOM_PHOTOS[11],
    status: 'ACTIVE',
  },
];

export const SEED_ROOMS: readonly SeedRoomDefinition[] = [
  {
    id: SEED_IDS.rooms.a101,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A101',
    description: 'Phòng tầng 1 diện tích 24m² tại Khu trọ Hòa Hưng, cửa sổ lớn mở ra hẻm nội bộ yên tĩnh nên đón gió và ánh sáng tự nhiên ổn định cả ngày.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh mini và đường truyền Wi-Fi tốc độ cao.\n- Giường gỗ, tủ quần áo 2 cánh, kệ bếp nấu ăn riêng và nhà vệ sinh khép kín.\n\nVị trí và nội quy: Ngay trục Cách Mạng Tháng 8 (Quận 3), thuận tiện di chuyển sang Quận 1 và Quận 10. Cư dân giữ yên tĩnh sau 22h30 và không nuôi thú cưng lớn trong phòng.',
    floor: 1, areaM2: 24, maxOccupants: 2, monthlyRent: 3800000, depositRequired: 3800000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(0), imageIds: roomImageIds(1, SEED_IDS.roomImages.a101),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a101Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
      { id: SEED_IDS.roomServiceFees.a101Wifi, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000, isRequired: false },
    ],
  },
  {
    id: SEED_IDS.rooms.a102,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A102',
    description: 'Phòng rộng rãi 26m² nằm mặt sau tòa nhà nên cách biệt hoàn toàn tiếng ồn mặt đường, rất phù hợp nghỉ ngơi và học tập tập trung.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh inverter tiết kiệm điện, tủ lạnh mini và Wi-Fi riêng từng tầng.\n- Khu bếp mặt đá granite sạch sẽ, dễ lau chùi cùng nhà vệ sinh khép kín thông thoáng.\n\nVị trí và nội quy: Thuộc khu trọ an ninh có bảo vệ 24/7 và camera hành lang tại Phường 10, Quận 3. Giờ giấc sinh hoạt văn minh, giữ trật tự chung sau 22h30.',
    floor: 1, areaM2: 26, maxOccupants: 2, monthlyRent: 4200000, depositRequired: 4200000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(1), imageIds: roomImageIds(2, SEED_IDS.roomImages.a102),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a102Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
      { id: SEED_IDS.roomServiceFees.a102Wifi, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000, isRequired: false },
    ],
  },
  {
    id: SEED_IDS.rooms.a201,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A201',
    description: 'Phòng tầng 2 diện tích 22m² sở hữu khung cửa kính rộng đón sáng tự nhiên, bố cục vuông vắn dễ sắp xếp góc làm việc hoặc bàn học cho 1 đến 2 người.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh và kết nối Wi-Fi ổn định.\n- Nhà vệ sinh riêng khép kín, hệ thống đèn sáng rõ và ổ cắm bố trí thuận tiện.\n\nVị trí và nội quy: Gần nút giao Dân Chủ và các tuyến xe buýt trung tâm Quận 3, phù hợp sinh viên hoặc nhân viên văn phòng. Tuân thủ quy định yên tĩnh sau 22h30 và không nuôi thú cưng lớn.',
    floor: 2, areaM2: 22, maxOccupants: 2, monthlyRent: 3500000, depositRequired: 3500000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(2), imageIds: roomImageIds(3, SEED_IDS.roomImages.a201),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a201Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.a202,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A202',
    description: 'Studio 25m² có ban công phơi đồ riêng, cách công viên Lê Thị Riêng 5 phút đi xe. Bàn làm việc, ghế, máy lạnh và rèm cản sáng đã lắp sẵn.',
    floor: 2, areaM2: 25, maxOccupants: 2, monthlyRent: 4000000, depositRequired: 4000000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(3), imageIds: roomImageIds(4, SEED_IDS.roomImages.a202),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a202Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.a203,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A203',
    description: 'Phòng góc 28m² hai mặt thoáng, ở thoải mái 3 người. Khu bếp tách gọn gần ban công, không ám mùi vào khu vực ngủ.',
    floor: 2, areaM2: 28, maxOccupants: 3, monthlyRent: 4600000, depositRequired: 4600000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(4), imageIds: roomImageIds(5, SEED_IDS.roomImages.a203),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a203Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.a301,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A301',
    description: 'Phòng tầng 3 đang bảo trì lại sơn tường và đường nước lavabo, dự kiến mở cho thuê lại sau khi hoàn tất nghiệm thu.',
    floor: 3, areaM2: 22, maxOccupants: 2, monthlyRent: 3400000, depositRequired: 3400000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'MAINTENANCE', visibilityStatus: 'HIDDEN',
    photoUrls: roomPhotos(5), imageIds: roomImageIds(6, SEED_IDS.roomImages.a301),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.a301Trash, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.b101,
    propertyId: SEED_IDS.properties.propB,
    roomCode: 'B101',
    description: 'Phòng giá hợp lý sát Làng Đại Học Quốc Gia, chỉ 5 phút tới UIT và Bách Khoa cơ sở Dĩ An. Có kệ bếp cơ bản và chỗ để xe miễn phí.',
    floor: 1, areaM2: 25, maxOccupants: 2, monthlyRent: 3200000, depositRequired: 3200000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(6), imageIds: roomImageIds(7, SEED_IDS.roomImages.b101),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.b101Wifi, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.b102,
    propertyId: SEED_IDS.properties.propB,
    roomCode: 'B102',
    description: 'Phòng 27m² đầy đủ nội thất cơ bản, tạm khóa bởi quản trị viên để xác minh thông tin phản ánh từ người thuê.',
    floor: 1, areaM2: 27, maxOccupants: 2, monthlyRent: 3500000, depositRequired: 3500000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    adminLocked: true, adminLockReason: 'Chờ xác minh phản ánh thông tin tin đăng phòng.',
    photoUrls: roomPhotos(7), imageIds: roomImageIds(8, SEED_IDS.roomImages.b102),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.b102Wifi, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.b201,
    propertyId: SEED_IDS.properties.propB,
    roomCode: 'B201',
    description: 'Phòng tầng 2 rộng 26m² có ban công thoáng nhìn ra hàng cây xanh mát, không gian yên tĩnh rất lý tưởng cho sinh viên tập trung học tập và nghỉ ngơi.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh, Wi-Fi tốc độ cao, ban công phơi đồ riêng và máy giặt tiện dụng.\n- Đồng hồ điện nước riêng minh bạch với đơn giá sinh viên (3.500đ/kWh và 15.000đ/m³).\n\nVị trí và nội quy: Nằm ngay khu vực Làng Đại Học Quốc Gia (TP. Thủ Đức), gần UIT và các trường thành viên. Cổng khóa vân tay 24/7, khách ở qua đêm cần đăng ký tạm trú.',
    floor: 2, areaM2: 26, maxOccupants: 2, monthlyRent: 2900000, depositRequired: 2900000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(8), imageIds: roomImageIds(9, SEED_IDS.roomImages.b201),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.b201Wifi, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    ],
  },
  {
    id: EXTRA_ROOM_IDS.b202,
    propertyId: SEED_IDS.properties.propB,
    roomCode: 'B202',
    description: 'Phòng sinh viên tiết kiệm diện tích 20m² tại tầng 2, thiết kế gọn gàng, cửa sổ thông gió tự nhiên giúp phòng luôn khô thoáng và sáng sủa.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh và Wi-Fi dùng chung ổn định.\n- Có sẵn nệm, bàn học dài 1m2 và quạt treo tường tiết kiệm điện cho nhu cầu học tập hằng ngày.\n\nVị trí và nội quy: Sát trạm xe buýt số 8 và 19 tại khu Làng Đại Học, thuận lợi di chuyển tới UIT và Bách Khoa cơ sở Dĩ An. Cổng vân tay an ninh, khách qua đêm vui lòng báo chủ trọ đăng ký tạm trú.',
    floor: 2, areaM2: 20, maxOccupants: 2, monthlyRent: 2500000, depositRequired: 2500000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(9), imageIds: roomImageIds(12),
    serviceFees: [{ id: cid('15000000', 14), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.b301,
    propertyId: SEED_IDS.properties.propB,
    roomCode: 'B301',
    description: 'Phòng tầng 3 diện tích lớn 30m² thoáng gió, không gian sinh hoạt thoải mái cho nhóm 3 bạn sinh viên ở ghép tiết kiệm chi phí.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh, Wi-Fi, máy giặt và ban công phơi đồ rộng ngay cùng tầng.\n- Mặt bằng phòng tách khu ngủ và khu để đồ rõ ràng, dễ bố trí 3 bộ bàn học gọn gàng.\n\nVị trí và nội quy: Cách cụm trường UIT và KHXH&NV chỉ vài phút di chuyển trong khu vực Làng Đại Học. Tòa nhà ra vào bằng khóa vân tay 24/7, đăng ký tạm trú đầy đủ cho khách lưu trú qua đêm.',
    floor: 3, areaM2: 30, maxOccupants: 3, monthlyRent: 3600000, depositRequired: 3600000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(10), imageIds: roomImageIds(13),
    serviceFees: [{ id: cid('15000000', 15), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: SEED_IDS.rooms.c101,
    propertyId: SEED_IDS.properties.propC,
    roomCode: 'C101',
    description: 'Phòng tầng 1 gọn gàng 23m² nằm trong khu dân cư Nguyễn Thái Bình sạch sẽ, ánh sáng hài hòa và lối ra vào tầng trệt thuận tiện.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh và Wi-Fi tốc độ cao.\n- Nhà vệ sinh riêng khép kín, khu vực bếp nhỏ dễ vệ sinh và đồng hồ điện nước tách biệt.\n\nVị trí và nội quy: Đi bộ ra chợ Hoàng Hoa Thám, gần trục Cộng Hòa và sân bay Tân Sơn Nhất, phù hợp người đi làm khu Tân Bình. Không hút thuốc tại hành lang chung và giữ vệ sinh khu gửi xe.',
    floor: 1, areaM2: 23, maxOccupants: 2, monthlyRent: 3900000, depositRequired: 3900000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(11), imageIds: roomImageIds(10, SEED_IDS.roomImages.c101),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.c101Wifi, feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true },
    ],
  },
  {
    id: SEED_IDS.rooms.c102,
    propertyId: SEED_IDS.properties.propC,
    roomCode: 'C102',
    description: 'Phòng lớn 29m² có gác lửng thoáng, bếp chữ L tiện nấu ăn gia đình nhỏ, an ninh cửa vân tay và camera từng hành lang.',
    floor: 1, areaM2: 29, maxOccupants: 3, monthlyRent: 4800000, depositRequired: 4800000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(12), imageIds: roomImageIds(11, SEED_IDS.roomImages.c102),
    serviceFees: [
      { id: SEED_IDS.roomServiceFees.c102Wifi, feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true },
    ],
  },
  {
    id: EXTRA_ROOM_IDS.c201,
    propertyId: SEED_IDS.properties.propC,
    roomCode: 'C201',
    description: 'Studio tối giản tone trắng sáng tại Tân Bình, ban công rộng phơi đồ thoải mái, cách sân bay Tân Sơn Nhất 10 phút di chuyển.',
    floor: 2, areaM2: 26, maxOccupants: 2, monthlyRent: 4400000, depositRequired: 4400000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(13), imageIds: roomImageIds(14),
    serviceFees: [{ id: cid('15000000', 16), feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.c202,
    propertyId: SEED_IDS.properties.propC,
    roomCode: 'C202',
    description: 'Phòng cửa sổ trời sáng đẹp, trang bị sẵn máy lạnh, tủ lạnh 130L và máy nước nóng trực tiếp. Hẻm xe hơi an ninh.',
    floor: 2, areaM2: 24, maxOccupants: 2, monthlyRent: 4100000, depositRequired: 4100000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(14), imageIds: roomImageIds(15),
    serviceFees: [{ id: cid('15000000', 17), feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.d101,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D101',
    description: 'Phòng ngay trung tâm Quận 10, đi bộ 3 phút ra Vạn Hạnh Mall và ĐH Ngoại Ngữ - Tin Học (HUFLIT). Thiết kế gọn gàng, sạch sẽ.',
    floor: 1, areaM2: 22, maxOccupants: 2, monthlyRent: 4300000, depositRequired: 4300000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(15), imageIds: roomImageIds(16),
    serviceFees: [{ id: cid('15000000', 18), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.d102,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D102',
    description: 'Phòng 24m² yên tĩnh mặt trong, thích hợp sinh viên Bách Khoa TP.HCM và Y Dược. Có bàn học, kệ sách và tủ quần áo rộng.',
    floor: 1, areaM2: 24, maxOccupants: 2, monthlyRent: 4500000, depositRequired: 4500000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(16), imageIds: roomImageIds(17),
    serviceFees: [{ id: cid('15000000', 19), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.d201,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D201',
    description: 'Căn hộ studio tầng 2 có ban công đón nắng sớm, nội thất gỗ sồi đồng bộ. Có sẵn bếp từ âm và máy hút mùi gọn nhẹ.',
    floor: 2, areaM2: 28, maxOccupants: 2, monthlyRent: 5200000, depositRequired: 5200000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(17), imageIds: roomImageIds(18),
    serviceFees: [{ id: cid('15000000', 20), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.d202,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D202',
    description: 'Phòng thoáng sáng 20m² dành cho 1 người ở thoải mái, tiết kiệm chi phí ngay khu trung tâm Quận 10, gần nhiều quán ăn sinh viên.',
    floor: 2, areaM2: 20, maxOccupants: 1, monthlyRent: 3300000, depositRequired: 3300000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(18), imageIds: roomImageIds(19),
    serviceFees: [{ id: cid('15000000', 21), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.d203,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D203',
    description: 'Phòng rộng 32m² cho nhóm 3–4 người ở ghép gần ĐH Bách Khoa. Có sẵn 2 tủ đồ riêng, ban công rộng và khu bếp tách biệt.',
    floor: 2, areaM2: 32, maxOccupants: 4, monthlyRent: 5800000, depositRequired: 5800000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(19), imageIds: roomImageIds(20),
    serviceFees: [{ id: cid('15000000', 22), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.e101,
    propertyId: EXTRA_PROPERTY_IDS.propE,
    roomCode: 'E101',
    description: 'Studio hiện đại gần ĐH Hutech và Ngoại Thương cơ sở 2, chỉ 5 phút qua Quận 1. Cửa sổ lớn thoáng khí, sàn gỗ sạch đẹp.',
    floor: 1, areaM2: 25, maxOccupants: 2, monthlyRent: 4700000, depositRequired: 4700000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(20), imageIds: roomImageIds(21),
    serviceFees: [{ id: cid('15000000', 23), feeName: 'Wi-Fi & rác', monthlyAmount: 120000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.e102,
    propertyId: EXTRA_PROPERTY_IDS.propE,
    roomCode: 'E102',
    description: 'Phòng có ban công hướng mát khu Nguyễn Gia Trí, nội thất đầy đủ máy lạnh, tủ lạnh, bàn ăn nhỏ. Xung quanh nhiều siêu thị tiện lợi.',
    floor: 1, areaM2: 27, maxOccupants: 2, monthlyRent: 5100000, depositRequired: 5100000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(21), imageIds: roomImageIds(22),
    serviceFees: [{ id: cid('15000000', 24), feeName: 'Wi-Fi & rác', monthlyAmount: 120000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.e201,
    propertyId: EXTRA_PROPERTY_IDS.propE,
    roomCode: 'E201',
    description: 'Phòng tầng 2 thiết kế tối giản kiểu Nhật, ánh sáng tự nhiên dồi dào, không gian yên tĩnh rất hợp làm việc từ xa (WFH).',
    floor: 2, areaM2: 29, maxOccupants: 2, monthlyRent: 5400000, depositRequired: 5400000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(22), imageIds: roomImageIds(23),
    serviceFees: [{ id: cid('15000000', 25), feeName: 'Wi-Fi & rác', monthlyAmount: 120000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.e202,
    propertyId: EXTRA_PROPERTY_IDS.propE,
    roomCode: 'E202',
    description: 'Phòng 21m² giá mềm tại Bình Thạnh, toilet riêng rộng có vách kính khô thoáng. Giờ giấc tự do, để xe tầng trệt có camera 24/7.',
    floor: 2, areaM2: 21, maxOccupants: 2, monthlyRent: 3700000, depositRequired: 3700000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(23), imageIds: roomImageIds(24),
    serviceFees: [{ id: cid('15000000', 26), feeName: 'Wi-Fi & rác', monthlyAmount: 120000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.f101,
    propertyId: EXTRA_PROPERTY_IDS.propF,
    roomCode: 'F101',
    description: 'Phòng mới sơn sửa sạch đẹp gần Emart Phan Văn Trị, hẻm an ninh dân trí cao. Có sẵn kệ bếp đá, tủ lạnh và điều hòa inverter.',
    floor: 1, areaM2: 23, maxOccupants: 2, monthlyRent: 2800000, depositRequired: 2800000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(24), imageIds: roomImageIds(25),
    serviceFees: [{ id: cid('15000000', 27), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.f102,
    propertyId: EXTRA_PROPERTY_IDS.propF,
    roomCode: 'F102',
    description: 'Phòng rộng 25m² có cửa sổ thoáng ra sân sau xanh mát, ở 2–3 người thoải mái, gần ĐH Công Nghiệp TP.HCM (IUH).',
    floor: 1, areaM2: 25, maxOccupants: 3, monthlyRent: 3100000, depositRequired: 3100000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(25), imageIds: roomImageIds(26),
    serviceFees: [{ id: cid('15000000', 28), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.f201,
    propertyId: EXTRA_PROPERTY_IDS.propF,
    roomCode: 'F201',
    description: 'Căn hộ mini ban công thoáng tại Gò Vấp, gió lùa mát cả ngày không cần bật điều hòa nhiều. Có máy giặt chung miễn phí trên sân thượng.',
    floor: 2, areaM2: 28, maxOccupants: 2, monthlyRent: 3400000, depositRequired: 3400000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(26), imageIds: roomImageIds(27),
    serviceFees: [{ id: cid('15000000', 29), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.f202,
    propertyId: EXTRA_PROPERTY_IDS.propF,
    roomCode: 'F202',
    description: 'Phòng tầng 2 tiết kiệm chi phí gần chợ Hạnh Thông Tây, nội thất cơ bản sạch sẽ, phù hợp sinh viên năm nhất hoặc người mới đi làm.',
    floor: 2, areaM2: 19, maxOccupants: 1, monthlyRent: 2400000, depositRequired: 2400000,
    electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(27), imageIds: roomImageIds(28),
    serviceFees: [{ id: cid('15000000', 30), feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true }],
  },
  {
    id: EXTRA_ROOM_IDS.a302,
    propertyId: SEED_IDS.properties.propA,
    roomCode: 'A302',
    description: 'Phòng tầng 3 cửa sổ đón gió tự nhiên, đang chờ người thuê xác nhận điều khoản hợp đồng điện tử trước khi giữ cọc.',
    floor: 3, areaM2: 23, maxOccupants: 2, monthlyRent: 3600000, depositRequired: 3600000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE',
    photoUrls: roomPhotos(12), imageIds: roomImageIds(29),
    serviceFees: [
      { id: cid('15000000', 31), feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
      { id: cid('15000000', 32), feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000, isRequired: false },
    ],
  },
  {
    id: EXTRA_ROOM_IDS.d301,
    propertyId: EXTRA_PROPERTY_IDS.propD,
    roomCode: 'D301',
    description: 'Studio tầng 3 diện tích 26m² thuộc Khu trọ Sư Vạn Hạnh, không gian sáng thoáng có ban công riêng giúp lưu thông không khí tốt.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh, Wi-Fi, máy giặt và ban công phơi đồ thoáng đãng.\n- Thiết kế khép kín sạch sẽ, sẵn sàng bàn giao ngay sau khi hoàn tất thủ tục đặt cọc và hợp đồng.\n\nVị trí và nội quy: Gần Vạn Hạnh Mall, HUFLIT và các trục đường trung tâm Quận 10. Ra vào bằng thẻ từ giờ giấc tự do, vui lòng phân loại rác đúng nơi quy định tại tầng trệt.',
    floor: 3, areaM2: 26, maxOccupants: 2, monthlyRent: 4100000, depositRequired: 4100000,
    electricityRate: 3800, waterRate: 18000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE', hasBalcony: true,
    photoUrls: roomPhotos(19), imageIds: roomImageIds(30),
    serviceFees: [
      { id: cid('15000000', 33), feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000, isRequired: true },
    ],
  },
];
