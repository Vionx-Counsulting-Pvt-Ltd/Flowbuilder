import { Router, type IRouter } from "express";
import healthRouter from "./health";
import platformRouter from "./platform";
import flowbuilderRouter from "./flowbuilder";
import storageRouter from "./storage";
import referenceTablesRouter from "./reference-tables";
import staffRouter from "./staff";

const router: IRouter = Router();

router.use(healthRouter);
// Before the workspace routers: those require a company membership.
router.use(platformRouter);
router.use(storageRouter);
router.use(referenceTablesRouter);
router.use(staffRouter);
router.use(flowbuilderRouter);

export default router;
