import {type Cradle} from '@fastify/awilix';
import {eq} from 'drizzle-orm';
import {type INotificationService} from '../notifications.port.js';
import {products, type Product} from '@/db/schema.js';
import {type Database} from '@/db/type.js';

const MILLISECONDS_PER_DAY = 1000 * 60 * 60 * 24;

export class ProductService {
	private readonly notificationService: INotificationService;
	private readonly db: Database;

	public constructor({ns, db}: Pick<Cradle, 'ns' | 'db'>) {
		this.notificationService = ns;
		this.db = db;
	}

	public async processProduct(product: Product): Promise<void> {
		switch (product.type) {
			case 'NORMAL': {
				await this.processNormalProduct(product);
				break;
			}

			case 'SEASONAL': {
				await this.processSeasonalProduct(product);
				break;
			}

			case 'EXPIRABLE': {
				await this.processExpirableProduct(product);
				break;
			}

			default: {
				break;
			}
		}
	}

	private async processNormalProduct(product: Product): Promise<void> {
		if (product.available > 0) {
			await this.decrementStock(product);
		} else if (product.leadTime > 0) {
			await this.notifyDelay(product);
		}
	}

	private async processSeasonalProduct(product: Product): Promise<void> {
		const now = new Date();

		if (this.isInSeason(product, now) && product.available > 0) {
			await this.decrementStock(product);
			return;
		}

		if (this.isBeforeSeasonStart(product, now)) {
			this.notificationService.sendOutOfStockNotification(product.name);
			return;
		}

		if (this.resupplyExceedsSeason(product, now)) {
			this.notificationService.sendOutOfStockNotification(product.name);
			await this.setAvailable(product, 0);
			return;
		}

		await this.notifyDelay(product);
	}

	private async processExpirableProduct(product: Product): Promise<void> {
		const now = new Date();

		if (product.available > 0 && product.expiryDate! > now) {
			await this.decrementStock(product);
		} else {
			this.notificationService.sendExpirationNotification(product.name, product.expiryDate!);
			await this.setAvailable(product, 0);
		}
	}

	private isInSeason(product: Product, now: Date): boolean {
		return now > product.seasonStartDate! && now < product.seasonEndDate!;
	}

	private isBeforeSeasonStart(product: Product, now: Date): boolean {
		return product.seasonStartDate! > now;
	}

	private resupplyExceedsSeason(product: Product, now: Date): boolean {
		const resupplyDate = new Date(now.getTime() + (product.leadTime * MILLISECONDS_PER_DAY));
		return resupplyDate > product.seasonEndDate!;
	}

	private async decrementStock(product: Product): Promise<void> {
		await this.db
			.update(products)
			.set({available: product.available - 1})
			.where(eq(products.id, product.id));
	}

	private async setAvailable(product: Product, value: number): Promise<void> {
		await this.db
			.update(products)
			.set({available: value})
			.where(eq(products.id, product.id));
	}

	private async notifyDelay(product: Product): Promise<void> {
		await this.db
			.update(products)
			.set({leadTime: product.leadTime})
			.where(eq(products.id, product.id));
		this.notificationService.sendDelayNotification(product.leadTime, product.name);
	}
}
